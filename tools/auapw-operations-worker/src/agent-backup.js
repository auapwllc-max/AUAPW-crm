/** AI backup for agents.
 *
 * Each agent's customer-facing JustCall number and Gmail address are linked to an AI assistant. When the agent
 * is away (not marked available for work, or not signed in to the CRM), or always if an admin chooses, the AI:
 *  - answers customer texts to the agent's JustCall number (JustCall "sms.received" webhook),
 *  - texts back a customer whose call to the agent was missed ("call.missed" and "call.voicemail" webhooks),
 *  - answers new customer emails in the agent's connected Gmail (checked by the 15-minute cron),
 *  - gives JustCall's AI Voice Agent (a paid JustCall add-on) what it needs to answer the agent's calls:
 *    GET /voice/agent-backup?agent=<voice key>&phone={{CallerNumber}}.
 * It follows the sales workflow: it collects the vehicle, the part and the ZIP code, answers general questions
 * from published AUAPW guidance, and leaves prices, payments and promises to the agent. Every conversation the
 * AI has is listed for the agent to follow up when they are back.
 *
 * Safety rules enforced in code, not only in the prompt:
 *  - never asks for, repeats or accepts card numbers, bank details or ID numbers, and never takes a payment;
 *  - never gives prices, discounts, stock or delivery promises (a reply that does is replaced by a safe one);
 *  - says it is an AI assistant in its first text to a customer, whenever a customer asks, and in every email;
 *  - stops after a few replies per conversation and hands the customer to the agent;
 *  - customers who text STOP are never texted again;
 *  - everything is off until an admin turns on the company switch and an agent's cover.
 * Not stored: customer message text, recordings, card or ID numbers. Customer numbers are kept as their last four
 * digits and a one-way hash. The AI's own replies are kept so the owner can review them. */
import { rank, eventStatement } from './data.js';
import { normalizePhone, validEmail, justcallConfigured, gmailConfigured, JUSTCALL_API, gmailAccessFor as gmailAccess, gmailRequest, messageText, stripQuoted, buildMime, b64url } from './comms.js';
import { containsCardNumber } from './pipeline.js';
import { AI_MODEL, reserveBudget } from './ai.js';
import { BRAND_LOCK, brandClean } from './assistant-scope.js';
import { salesTalkingPoints } from './knowledge.js';

export const WEBHOOK_PATH = '/webhooks/justcall/agent-backup';
export const AGENT_VOICE_PATH = '/voice/agent-backup';
export const COVER_MODES = Object.freeze(['off', 'away', 'always']);
export const BACKUP_LIMITS = Object.freeze({ smsChars: 480, emailChars: 1500, history: 8, guidance: 4, emailsPerRun: 10, emailLookbackHours: 3, missedCallGapHours: 12, voicePerHour: 200, aiTimeoutMs: 20000, timestampSkewMinutes: 15 });
const DEFAULTS = Object.freeze({ enabled: false, textsEnabled: true, missedCallsEnabled: true, emailEnabled: true, maxRepliesPerConversation: 4, maxRepliesPerDay: 150, updatedBy: '', updatedAt: '', storageReady: false });
const STAFF_ROLES = ['sales', 'staff', 'manager', 'admin'];
const AI_USER = Object.freeze({ id: 'system:agent-backup', name: 'AI backup', role: 'sales', is_active: 1 });
const COMPANY_DOMAINS = ['auapw.com', 'auapw.org', 'rtsautoparts.us'];
const PUBLIC_MAIL = ['gmail.com', 'googlemail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'aol.com', 'icloud.com', 'live.com', 'msn.com'];
const ALLOWED_LINK = /^https?:\/\/(?:www\.)?auapw\.com(?:\/|$)/i;

/* ------------------------------------------------------------------ small helpers */
function issue(message, status = 400, code = 'AGENT_BACKUP_INVALID') { const e = new Error(message); e.status = status; e.code = code; e.agentBackup = true; throw e; }
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const clean = (value, max) => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
const oneLine = (value, max) => clean(value, max).replace(/\s+/g, ' ');
const firstName = name => oneLine(name, 80).split(' ')[0] || 'your agent';
const last4 = value => { const d = String(value || '').replace(/\D/g, ''); return d.length >= 4 ? d.slice(-4) : ''; };
async function soft(db, sql, params = []) { try { if (typeof db?.prepare !== 'function') return null; return (await db.prepare(sql).bind(...params).all()).results || []; } catch { return null; } }
async function softOne(db, sql, params = []) { const r = await soft(db, sql, params); return r ? r[0] || null : null; }
async function exec(db, sql, params = []) { if (typeof db?.prepare !== 'function') issue('AI backup storage is not set up. Apply agent-backup-schema.sql to the operations database.', 503, 'AGENT_BACKUP_STORAGE'); try { return await db.prepare(sql).bind(...params).run(); } catch { issue('AI backup storage is not set up. Apply agent-backup-schema.sql to the operations database.', 503, 'AGENT_BACKUP_STORAGE'); } }
const enc = new TextEncoder();
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
async function sha256Hex(text) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(text))); }
/** A one-way key for a customer number or email, so a conversation can be followed without keeping the contact. */
export async function contactHash(env, contact) { const salt = typeof env?.AGENT_BACKUP_SALT === 'string' && env.AGENT_BACKUP_SALT.length >= 16 ? env.AGENT_BACKUP_SALT : 'auapw-agent-backup-v1'; return (await sha256Hex(salt + '|' + String(contact || '').toLowerCase())).slice(0, 40); }
async function sameText(a, b) { const [x, y] = await Promise.all([sha256Hex('cmp|' + a), sha256Hex('cmp|' + b)]); let d = 0; for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i); return d === 0 && a.length === b.length; }

/* ------------------------------------------------------------------ settings and roster */
export function agentBackupMeta(user) { const r = rank(user); return { canRead: r >= 1, canSeeTeam: r >= 3, canManage: r >= 4 }; }

export async function loadSettings(env) {
  const row = await softOne(env.OPS, 'SELECT * FROM ops_agent_backup_settings WHERE id=1');
  if (!row) return { ...DEFAULTS };
  return { enabled: row.enabled === 1, textsEnabled: row.texts_enabled === 1, missedCallsEnabled: row.missed_calls_enabled === 1, emailEnabled: row.email_enabled === 1, maxRepliesPerConversation: Number(row.max_replies_per_conversation) || DEFAULTS.maxRepliesPerConversation, maxRepliesPerDay: Number(row.max_replies_per_day) || DEFAULTS.maxRepliesPerDay, updatedBy: row.updated_by || '', updatedAt: row.updated_at || '', storageReady: true };
}

/** Is the agent away right now? Away = their work availability is switched off, or they have not been signed in
 * to the CRM in the last few minutes (presence lease expired). Managers and admins have no availability switch,
 * so only their presence counts. */
export function isAway({ available, presenceUntil, availabilityKnown }, now = Date.now()) {
  const present = !!presenceUntil && Date.parse(presenceUntil) > now;
  if (!present) return true;
  return availabilityKnown && !available;
}
export function covered(agent, now = Date.now()) {
  if (!agent || agent.cover === 'off' || !agent.active) return false;
  if (agent.cover === 'always') return true;
  return isAway(agent, now);
}

/** Every staff member with what links them to the AI: their JustCall line (set here, else the line saved in Calls & email
 * settings, else the phone number on their account from the invitation), Gmail address and cover. */
export async function agentRoster(env, now = Date.now()) {
  const users = (await soft(env.READ, "SELECT id,name,email,phone,role,is_active FROM users WHERE role IN ('sales','staff','manager','admin') ORDER BY name")) || (await soft(env.READ, "SELECT id,name,email,'' AS phone,role,is_active FROM users WHERE role IN ('sales','staff','manager','admin') ORDER BY name")) || [];
  if (!users.length) return [];
  const ids = JSON.stringify(users.map(u => String(u.id)));
  const [settings, prefs, gmail, avail, presence] = await Promise.all([
    soft(env.OPS, 'SELECT user_id,cover,justcall_line,voice_key,updated_at FROM ops_agent_backup_agents WHERE user_id IN (SELECT value FROM json_each(?))', [ids]),
    soft(env.OPS, 'SELECT user_id,preferences_json FROM ops_communication_preferences WHERE user_id IN (SELECT value FROM json_each(?))', [ids]),
    soft(env.OPS, 'SELECT user_id,email,last_error FROM ops_gmail_accounts WHERE user_id IN (SELECT value FROM json_each(?))', [ids]),
    soft(env.OPS, 'SELECT user_id,available,lease_expires_at FROM ops_work_availability WHERE user_id IN (SELECT value FROM json_each(?))', [ids]),
    soft(env.OPS, 'SELECT user_id,lease_expires_at FROM ops_staff_presence WHERE user_id IN (SELECT value FROM json_each(?))', [ids]),
  ]);
  const by = (list, key = 'user_id') => new Map((list || []).map(r => [String(r[key]), r]));
  const s = by(settings), p = by(prefs), g = by(gmail), a = by(avail), pr = by(presence);
  return users.filter(u => STAFF_ROLES.includes(u.role) && u.id !== 'system' && u.email !== 'break-glass@local').map(u => {
    const id = String(u.id), row = s.get(id), pref = p.get(id), mail = g.get(id), av = a.get(id), pres = pr.get(id);
    let savedLine = ''; try { savedLine = normalizePhone(JSON.parse(pref?.preferences_json || '{}').justcallLine); } catch { savedLine = ''; }
    const accountPhone = normalizePhone(u.phone), own = normalizePhone(row?.justcall_line);
    const leases = [pres?.lease_expires_at, av?.lease_expires_at].filter(Boolean).sort();
    const agent = {
      id, name: oneLine(u.name, 120) || 'Team member', role: u.role, active: Number(u.is_active) === 1,
      cover: COVER_MODES.includes(row?.cover) ? row.cover : 'off', coverSince: row?.updated_at || '',
      line: own || savedLine || accountPhone, lineSource: own ? 'backup' : savedLine ? 'calls_settings' : accountPhone ? 'account' : '',
      loginEmail: validEmail(String(u.email || '').toLowerCase()) ? String(u.email).toLowerCase() : '',
      gmail: mail?.email || '', gmailProblem: mail?.last_error || '', voiceKey: row?.voice_key || '',
      availabilityKnown: !!av, available: Number(av?.available) === 1, presenceUntil: leases.length ? leases[leases.length - 1] : '',
    };
    agent.away = isAway(agent, now); agent.coveredNow = covered(agent, now);
    return agent;
  });
}
export async function agentForLine(env, line, agentEmail = '', now = Date.now()) {
  const roster = await agentRoster(env, now), want = normalizePhone(line);
  return (want && roster.find(a => a.line === want)) || (validEmail(String(agentEmail).toLowerCase()) && roster.find(a => a.loginEmail === String(agentEmail).toLowerCase() || a.gmail === String(agentEmail).toLowerCase())) || null;
}

/* ------------------------------------------------------------------ what the customer wrote, and what the AI may say */
const STOP_WORDS = /^\s*(stop|stopall|unsubscribe|cancel|end|quit|opt[\s-]?out)\s*[.!]*\s*$/i;
const ASKS_IF_AI = /\b(are|r)\s+(you|u)\s+(an?\s+)?(ai|a\.i\.|bot|robot|machine|computer|automated|real|human|person|live)\b|\bis\s+this\s+(an?\s+)?(ai|bot|robot|automated|real person|human)\b|\b(talking|speaking|chatting)\s+(to|with)\s+(an?\s+)?(ai|bot|robot|human|person)\b/i;
const WANTS_PERSON = /\b(real person|human|live agent|manager|supervisor|complain|complaint|lawyer|attorney|sue|chargeback|dispute|bbb|refund|money back|cancel (my )?order|scam|fraud)\b/i;
const SENSITIVE_IN = /\b(ssn|social security|driver'?s? licen[cs]e (no|number|#)|routing number|account number|cvv|cvc|security code)\b/i;

/** Decides how to answer a customer message before any AI runs. */
export function classifyMessage(text) {
  const body = String(text || '');
  if (STOP_WORDS.test(body)) return { kind: 'stop' };
  if (containsCardNumber([body]) || SENSITIVE_IN.test(body)) return { kind: 'sensitive' };
  if (WANTS_PERSON.test(body)) return { kind: 'person', asksIfAi: ASKS_IF_AI.test(body) };
  return { kind: 'ai', asksIfAi: ASKS_IF_AI.test(body) };
}

export function disclosure(agentName) { return `this is ${firstName(agentName)}'s AI assistant at AUAPW`; }
export function fixedReply(kind, agentName, channel = 'sms') {
  const first = firstName(agentName), me = disclosure(agentName);
  const texts = {
    sensitive: `Hi, ${me}. For your safety, please don't send card numbers, bank details or ID numbers by ${channel === 'email' ? 'email' : 'text'}. ${first} will send you a secure payment link or call you to finish up.`,
    person: `Hi, ${me}. I've let ${first} know you'd like to speak with someone, and they'll get back to you as soon as they can.`,
    missed: `Hi, ${me}. Sorry we missed your call. ${first} will call you back as soon as possible. If you text me the year, make and model of your vehicle and the part you need, I can get started now.`,
    fallback: `Hi, ${me}. Thanks for your message. ${first} is away right now and will get back to you as soon as possible.`,
    limit: '',
  };
  return texts[kind] ?? texts.fallback;
}

const PRICE = /\$\s?\d|\b\d[\d,]*(\.\d{2})?\s?(dollars|usd|bucks)\b|\b(price|cost)s?\s+(is|are|would be|will be)\s+\d/i;
const ASKS_SENSITIVE_OUT = /\b(send|share|give|text|email|provide|read|tell)\b[^.?!]{0,50}\b(card|cvv|cvc|security code|expiration|bank|routing|account number|ssn|social security|licen[cs]e number|id number|passport)\b/i;
const PROMISES = /\b(guarantee[ds]?|i promise|we promise|in stock|ships? (today|tomorrow)|will (arrive|be delivered) (on|by)|refund(ed)? you|full refund|discount|% off|free shipping)\b/i;
const CLAIMS_HUMAN = /\b(i am|i'm)\s+(a\s+)?(real\s+)?(human|person|live agent)\b|\bnot\s+(an?\s+)?(ai|bot|robot)\b/i;
const PHONE_LIKE = /(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g;
const EMAIL_LIKE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/g;
const LINK_LIKE = /\bhttps?:\/\/[^\s)]+|\bwww\.[^\s)]+/gi;

/** Checks an AI reply against the rules. Returns {ok, text, problem}. Never lets a rule-breaking reply out. */
export function checkReply(env, raw, { channel = 'sms', agentName = '', agentLine = '', agentEmail = '', mustDisclose = false } = {}) {
  let text = String(raw || '').replace(/\*\*|__|`/g, '').replace(/^\s*(subject|re):.*$/gim, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  text = text.replace(/^["']|["']$/g, '').trim();
  if (env) text = brandClean(env, text);
  const max = channel === 'email' ? BACKUP_LIMITS.emailChars : BACKUP_LIMITS.smsChars;
  if (!text) return { ok: false, problem: 'empty' };
  if (containsCardNumber([text])) return { ok: false, problem: 'card number' };
  if (ASKS_SENSITIVE_OUT.test(text)) return { ok: false, problem: 'asked for payment or ID details' };
  if (PRICE.test(text)) return { ok: false, problem: 'gave a price' };
  if (PROMISES.test(text)) return { ok: false, problem: 'made a promise' };
  if (CLAIMS_HUMAN.test(text)) return { ok: false, problem: 'claimed to be human' };
  for (const link of text.match(LINK_LIKE) || []) if (!ALLOWED_LINK.test(link.startsWith('www.') ? 'https://' + link : link)) return { ok: false, problem: 'outside link' };
  const lineDigits = String(agentLine || '').replace(/\D/g, '').slice(-10);
  for (const phone of text.match(PHONE_LIKE) || []) if (phone.replace(/\D/g, '').slice(-10) !== lineDigits) return { ok: false, problem: 'other phone number' };
  for (const mail of text.match(EMAIL_LIKE) || []) if (mail.toLowerCase() !== String(agentEmail || '').toLowerCase()) return { ok: false, problem: 'other email address' };
  if (mustDisclose && !/\bAI assistant\b/i.test(text)) text = `Hi, ${disclosure(agentName)}. ` + text.replace(/^(hi|hello|hey)[^.!?,]*[.!?,]\s*/i, '');
  if (text.length > max) { const cut = text.slice(0, max); const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! ')); text = (end > max * 0.5 ? cut.slice(0, end + 1) : cut.slice(0, max - 1) + '…').trim(); }
  return { ok: true, text };
}

/* ------------------------------------------------------------------ customer context (read only, small) */
const digitsSql = col => `substr(replace(replace(replace(replace(replace(replace(${col},' ',''),'-',''),'(',''),')',''),'+',''),'.',''),-10)`;
function orderWords(o) {
  if (!o) return '';
  if (o.delivered_at) return 'delivered';
  if (o.shipped_at) return 'shipped';
  if (/refund/i.test(o.status || '')) return 'refund in progress';
  if (/paid|captured|succeeded/i.test(o.payment_status || '')) return 'paid, being prepared';
  return 'waiting for payment';
}
/** What the AI may know about the customer: first name, vehicle, part and plain-word statuses. No addresses,
 * amounts, VINs, card data or tracking numbers. */
export async function customerContext(env, { phone = '', email = '' } = {}) {
  const digits = String(phone || '').replace(/\D/g, '').slice(-10), mail = validEmail(String(email || '').toLowerCase()) ? String(email).toLowerCase() : '';
  if (!digits && !mail) return { known: false };
  const where = digits ? `${digitsSql('phone')}=?` : 'lower(email)=?', key = digits || mail;
  const [lead, order] = await Promise.all([
    softOne(env.READ, `SELECT name,year,make,model,part_type,part_description,status FROM parts_requests WHERE ${where} ORDER BY created_at DESC LIMIT 1`, [key]),
    softOne(env.READ, `SELECT customer_name,status,payment_status,shipped_at,delivered_at FROM orders WHERE ${where} ORDER BY created_at DESC LIMIT 1`, [key]),
  ]);
  if (!lead && !order) return { known: false };
  return {
    known: true,
    firstName: firstName(lead?.name || order?.customer_name || '').replace(/^your agent$/, ''),
    vehicle: lead ? oneLine([lead.year, lead.make, lead.model].filter(Boolean).join(' '), 80) : '',
    part: lead ? oneLine(lead.part_type || lead.part_description, 120) : '',
    requestStatus: lead ? oneLine(lead.status, 40) : '',
    orderStatus: orderWords(order),
  };
}

/* ------------------------------------------------------------------ the AI */
export function backupPrompt(agentName, channel) {
  const first = firstName(agentName), how = channel === 'email' ? 'email' : 'text message';
  return `${BRAND_LOCK}
You are the AI assistant covering for ${first}, an AUAPW parts specialist who is away right now. You answer a customer by ${how} the way a helpful, friendly live agent would, following AUAPW's sales workflow:
1. Find out what is still missing: the vehicle year, make and model (the VIN helps), the part they need (engine, transmission or other), and their ZIP code for shipping. Ask for at most two things at a time.
2. Answer general questions only from the AUAPW guidance supplied (condition, mileage, warranty, shipping, returns). If the guidance does not cover it, say ${first} will confirm.
3. Tell the customer ${first} will confirm the price, availability and next steps when they are back.
Rules you must always follow:
- Never give a price, quote, discount, stock level or delivery date.
- Never ask for, repeat or accept card numbers, bank details, ID or Social Security numbers, and never take a payment. ${first} sends a secure payment link or invoice.
- You are an AI assistant. Never say or suggest you are a person. If asked, say plainly that you are ${first}'s AI assistant.
- Do not promise refunds, warranty terms, or anything about a dispute. Say ${first} or a manager will follow up.
- Do not include links, phone numbers or email addresses.
- ${channel === 'email' ? 'Write a short email body of at most 120 words, with no subject line and no signature.' : 'Write one text message of at most 300 characters.'}
Reply with the message text only.`;
}

async function runModel(env, system, facts) {
  if (!env?.AI || typeof env.AI.run !== 'function') return { ok: false, problem: 'Workers AI is not connected' };
  try { const budget = await reserveBudget(env); if (!budget) return { ok: false, problem: 'the daily AI limit was reached' }; } catch { /* no usage table: carry on */ }
  try {
    const run = env.AI.run(AI_MODEL, { messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(facts) }], temperature: 0.3, max_tokens: 350, stream: false });
    const result = await Promise.race([run, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), BACKUP_LIMITS.aiTimeoutMs))]);
    const text = typeof result === 'string' ? result : result?.response;
    return typeof text === 'string' && text.trim() ? { ok: true, text } : { ok: false, problem: 'the AI gave no answer' };
  } catch { return { ok: false, problem: 'the AI did not answer in time' }; }
}

/** Writes the reply to one customer message. Returns {text, handoff, source, problem}. Sends nothing. */
export async function composeReply(env, { agent, channel = 'sms', message = '', history = [], customer = { known: false }, firstContact = true }) {
  const kind = classifyMessage(message);
  if (kind.kind === 'stop') return { text: '', handoff: false, source: 'stop' };
  if (kind.kind === 'sensitive' || kind.kind === 'person') return { text: fixedReply(kind.kind, agent.name, channel), handoff: true, source: kind.kind };
  let guidance = [];
  try { const points = await salesTalkingPoints(env, AI_USER, { text: message, make: '', partType: '' }); guidance = [...points.faqs, ...points.rebuttals].slice(0, BACKUP_LIMITS.guidance).map(p => ({ title: p.title, say: p.say })); } catch { guidance = []; }
  const facts = { channel, customerMessage: clean(message, channel === 'email' ? 3000 : 1600), recentConversation: history.slice(-BACKUP_LIMITS.history), customerRecord: customer, guidance, customerAskedIfAi: !!kind.asksIfAi };
  const model = await runModel(env, backupPrompt(agent.name, channel), facts);
  if (!model.ok) return { text: fixedReply('fallback', agent.name, channel), handoff: true, source: 'fallback', problem: model.problem };
  const checked = checkReply(env, model.text, { channel, agentName: agent.name, agentLine: agent.line, agentEmail: agent.gmail, mustDisclose: channel === 'sms' && (firstContact || kind.asksIfAi) });
  if (!checked.ok) return { text: fixedReply('fallback', agent.name, channel), handoff: true, source: 'fallback', problem: checked.problem };
  return { text: checked.text, handoff: false, source: 'ai' };
}
export function emailSignature(agentName) { const first = firstName(agentName); return `\n\n${first}'s AI assistant at AUAPW\n(I'm an AI replying while ${first} is away. ${first} will follow up personally.)`; }

/* ------------------------------------------------------------------ event log */
async function claim(env, key, channel, agent, contact) {
  const now = iso(), id = crypto.randomUUID();
  const result = await exec(env.OPS, "INSERT OR IGNORE INTO ops_agent_backup_events(id,event_key,channel,agent_id,agent_name,contact_hash,contact_last4,outcome,reason,created_at) VALUES(?,?,?,?,?,?,?,'skipped','working',?)", [id, key.slice(0, 200), channel, agent?.id || '', oneLine(agent?.name, 120), contact ? await contactHash(env, contact) : '', last4(contact), now]);
  return Number(result?.meta?.changes ?? result?.changes ?? 0) > 0 ? id : null;
}
async function finish(env, id, outcome, reason, reply = '', needsFollowUp = false) {
  await exec(env.OPS, 'UPDATE ops_agent_backup_events SET outcome=?,reason=?,reply=?,needs_follow_up=? WHERE id=?', [outcome, oneLine(reason, 200), clean(reply, 4000), needsFollowUp ? 1 : 0, id]);
  return { outcome, reason };
}
async function repliesSince(env, filter, params, hours) { const r = await softOne(env.OPS, `SELECT COUNT(*) AS n FROM ops_agent_backup_events WHERE outcome IN ('replied','handed_off') AND reply<>'' AND created_at>? AND ${filter}`, [iso(Date.now() - hours * 3600e3), ...params]); return Number(r?.n || 0); }
async function optedOut(env, hash) { return !!(await softOne(env.OPS, 'SELECT 1 AS x FROM ops_agent_backup_optouts WHERE contact_hash=?', [hash])); }

/* ------------------------------------------------------------------ JustCall */
/** JustCall's dynamic webhook signature: hex HMAC-SHA256 with the API secret over
 * "<secret>|<url-encoded webhook_url>|<type>|<x-justcall-request-timestamp>". */
export async function justcallSignature(secret, webhookUrl, type, timestamp) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(`${secret}|${encodeURIComponent(webhookUrl)}|${type}|${timestamp}`)));
}
export async function verifyJustCall(env, headers, payload, now = Date.now()) {
  const given = String(headers.get('x-justcall-signature') || '').toLowerCase(), ts = String(headers.get('x-justcall-request-timestamp') || '');
  if (!/^[a-f0-9]{64}$/.test(given) || !ts || ts.length > 40 || typeof payload?.type !== 'string' || typeof payload?.webhook_url !== 'string') return false;
  const n = Number(ts), when = Number.isFinite(n) ? (n > 1e12 ? n : n * 1000) : Date.parse(ts);
  if (Number.isFinite(when) && Math.abs(now - when) > BACKUP_LIMITS.timestampSkewMinutes * 60e3) return false;
  return sameText(given, await justcallSignature(env.JUSTCALL_API_SECRET, payload.webhook_url, payload.type, ts));
}
async function jcSend(env, from, to, body, fetcher) {
  try {
    const r = await fetcher(JUSTCALL_API + '/texts/new', { method: 'POST', headers: { authorization: `${env.JUSTCALL_API_KEY}:${env.JUSTCALL_API_SECRET}`, accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ justcall_number: from, contact_number: to, body }) });
    return r?.ok ? { ok: true } : { ok: false, problem: `JustCall refused the text (${r?.status || 'no answer'})` };
  } catch { return { ok: false, problem: 'JustCall could not be reached' }; }
}
async function jcHistory(env, contact, line, fetcher) {
  try {
    const r = await fetcher(JUSTCALL_API + '/texts?' + new URLSearchParams({ contact_number: contact, per_page: String(BACKUP_LIMITS.history + 1), order: 'desc', sort: 'datetime' }), { headers: { authorization: `${env.JUSTCALL_API_KEY}:${env.JUSTCALL_API_SECRET}`, accept: 'application/json' } });
    const data = r?.ok ? await r.json() : null, list = Array.isArray(data?.data) ? data.data : [];
    return list.filter(t => !line || normalizePhone(t?.justcall_number) === line).slice(1).reverse().map(t => ({ from: /^in/i.test(String(t?.direction || '')) ? 'customer' : 'AUAPW', text: clean(t?.sms_info?.body, 500) })).filter(t => t.text);
  } catch { return []; }
}

export async function handleInboundText(env, data, { fetcher = globalThis.fetch, now = Date.now(), eventKey } = {}) {
  const contact = normalizePhone(data?.contact_number), line = normalizePhone(data?.justcall_number);
  const agent = await agentForLine(env, line, data?.agent_email, now);
  const id = await claim(env, eventKey || `sms:${data?.id}`, 'sms', agent, contact); if (!id) return { outcome: 'duplicate' };
  const settings = await loadSettings(env);
  if (!settings.enabled || !settings.textsEnabled) return finish(env, id, 'skipped', 'AI backup for texts is switched off');
  if (!/^in/i.test(String(data?.direction || 'incoming'))) return finish(env, id, 'skipped', 'not an incoming text');
  if (!contact) return finish(env, id, 'skipped', 'no customer number');
  if (!agent) return finish(env, id, 'skipped', 'no agent is linked to this line');
  if (!covered(agent, now)) return finish(env, id, 'skipped', agent.cover === 'off' ? 'AI backup is off for this agent' : 'agent is available');
  const hash = await contactHash(env, contact), message = clean(data?.sms_info?.body, 1600);
  if (classifyMessage(message).kind === 'stop') { await exec(env.OPS, 'INSERT OR IGNORE INTO ops_agent_backup_optouts(contact_hash,created_at) VALUES(?,?)', [hash, iso(now)]); return finish(env, id, 'refused', 'customer asked to stop texts', '', true); }
  if (await optedOut(env, hash)) return finish(env, id, 'skipped', 'customer opted out of texts');
  if (!message) return finish(env, id, 'handed_off', 'picture or empty text', '', true);
  if (await repliesSince(env, 'contact_hash=?', [hash], 24) >= settings.maxRepliesPerConversation) return finish(env, id, 'handed_off', 'reply limit for this conversation reached, waiting for the agent', '', true);
  if (await repliesSince(env, '1=1', [], 24) >= settings.maxRepliesPerDay) return finish(env, id, 'handed_off', 'daily AI reply limit reached', '', true);
  const firstContact = (await repliesSince(env, 'contact_hash=?', [hash], 24)) === 0;
  const [history, customer] = await Promise.all([jcHistory(env, contact, line, fetcher), customerContext(env, { phone: contact })]);
  const reply = await composeReply(env, { agent, channel: 'sms', message, history, customer, firstContact });
  if (!reply.text) return finish(env, id, 'skipped', 'nothing to send');
  const sent = await jcSend(env, line || agent.line, contact, reply.text, fetcher);
  if (!sent.ok) return finish(env, id, 'handed_off', sent.problem, '', true);
  return finish(env, id, reply.handoff ? 'handed_off' : 'replied', reply.problem ? `safe reply sent (${reply.problem})` : reply.source === 'ai' ? 'AI answered' : `${reply.source} reply sent`, reply.text, true);
}

export async function handleMissedCall(env, data, { fetcher = globalThis.fetch, now = Date.now(), eventKey } = {}) {
  const contact = normalizePhone(data?.contact_number), line = normalizePhone(data?.justcall_number);
  const agent = await agentForLine(env, line, data?.agent_email, now);
  const id = await claim(env, eventKey || `call:${data?.id}`, 'missed_call', agent, contact); if (!id) return { outcome: 'duplicate' };
  const settings = await loadSettings(env);
  if (!settings.enabled || !settings.missedCallsEnabled) return finish(env, id, 'skipped', 'AI backup for missed calls is switched off');
  if (!/^in/i.test(String(data?.call_info?.direction || 'incoming'))) return finish(env, id, 'skipped', 'not an incoming call');
  if (!contact) return finish(env, id, 'skipped', 'no caller number');
  if (!agent) return finish(env, id, 'skipped', 'no agent is linked to this line');
  if (agent.cover === 'off' || !agent.active) return finish(env, id, 'skipped', 'AI backup is off for this agent');
  const hash = await contactHash(env, contact);
  if (await optedOut(env, hash)) return finish(env, id, 'skipped', 'customer opted out of texts', '', true);
  if (await repliesSince(env, "contact_hash=? AND channel='missed_call'", [hash], BACKUP_LIMITS.missedCallGapHours) > 0) return finish(env, id, 'handed_off', 'already texted this caller recently', '', true);
  if (await repliesSince(env, '1=1', [], 24) >= settings.maxRepliesPerDay) return finish(env, id, 'handed_off', 'daily AI reply limit reached', '', true);
  const text = fixedReply('missed', agent.name), sent = await jcSend(env, line || agent.line, contact, text, fetcher);
  if (!sent.ok) return finish(env, id, 'handed_off', sent.problem, '', true);
  return finish(env, id, 'replied', 'missed call, texted back', text, true);
}

/** POST /webhooks/justcall/agent-backup. Checks JustCall's signature, answers at once, works in the background. */
export async function justcallWebhook(request, env, ctx, { fetcher = globalThis.fetch, now = Date.now() } = {}) {
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
  if (request.method !== 'POST') return reply({ ok: false, error: 'Use POST.' }, 405);
  if (!justcallConfigured(env)) return reply({ ok: false, error: 'Not set up.' }, 503);
  if (Number(request.headers.get('content-length')) > 64000) return reply({ ok: false, error: 'Too large.' }, 413);
  let payload; try { const text = await request.text(); if (text.length > 64000) return reply({ ok: false, error: 'Too large.' }, 413); payload = JSON.parse(text); } catch { return reply({ ok: false, error: 'Send JSON.' }, 400); }
  if (!(await verifyJustCall(env, request.headers, payload, now))) return reply({ ok: false, error: 'Not allowed.' }, 401);
  const type = String(payload.type), data = payload.data || {}, key = `${type}:${String(data.id ?? payload.request_id ?? '').slice(0, 80)}`;
  let work = null;
  if (type === 'sms.received' || (type === 'sms.sent_received' && /^in/i.test(String(data.direction || '')))) work = handleInboundText(env, data, { fetcher, now, eventKey: 'sms:' + String(data.id ?? payload.request_id) });
  else if (type === 'call.missed' || type === 'call.voicemail') work = handleMissedCall(env, data, { fetcher, now, eventKey: 'call:' + String(data.id ?? payload.request_id) });
  else if (type === 'call.ai_voice_agent') work = logVoiceCall(env, data, key, now);
  if (!work) return reply({ ok: true, ignored: type.slice(0, 40) });
  const safe = work.catch(() => console.error(JSON.stringify({ event: 'agent_backup_webhook_failed', type: type.slice(0, 40) })));
  if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(safe); else await safe;
  return reply({ ok: true });
}
async function logVoiceCall(env, data, key, now) {
  const contact = normalizePhone(data?.contact_number), agent = await agentForLine(env, data?.justcall_number, data?.agent_email, now);
  const id = await claim(env, 'voice:' + key, 'voice', agent, contact); if (!id) return { outcome: 'duplicate' };
  return finish(env, id, 'replied', 'answered by the JustCall AI Voice Agent', '', true);
}

/** GET /voice/agent-backup?agent=<voice key>&phone={{CallerNumber}} for JustCall's AI Voice Agent "before call"
 * action. Needs "Authorization: Bearer <AGENT_VOICE_TOKEN>". Gives the agent's first name, how to greet, and
 * the caller's first name, vehicle, part and plain-word status if their number is on a request or order. */
export async function agentVoiceContext(request, env, { now = Date.now() } = {}) {
  const out = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
  if (request.method !== 'GET') return out({ ok: false, error: 'Use GET.' }, 405);
  const token = typeof env?.AGENT_VOICE_TOKEN === 'string' ? env.AGENT_VOICE_TOKEN : '';
  if (token.length < 32) return out({ ok: false, error: 'Not set up.' }, 503);
  const given = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!given || !(await sameText(given, token))) return out({ ok: false, error: 'Not allowed.' }, 401);
  const settings = await loadSettings(env);
  const url = new URL(request.url), key = String(url.searchParams.get('agent') || ''), caller = normalizePhone(url.searchParams.get('phone'));
  const busy = await softOne(env.OPS, "SELECT COUNT(*) AS n FROM ops_agent_backup_events WHERE channel='voice' AND created_at>?", [iso(now - 3600e3)]);
  if (Number(busy?.n || 0) >= BACKUP_LIMITS.voicePerHour) return out({ ok: false, error: 'Too many requests.' }, 429);
  const agent = /^[a-f0-9]{16,40}$/.test(key) ? (await agentRoster(env, now)).find(a => a.voiceKey === key) : null;
  if (!settings.enabled || !agent || agent.cover === 'off') return out({ ok: true, active: false, greeting: 'Thanks for calling AUAPW. Please leave your name, vehicle and the part you need, and we will call you back.' });
  const first = firstName(agent.name), customer = caller ? await customerContext(env, { phone: caller }) : { known: false };
  const id = crypto.randomUUID();
  await soft(env.OPS, "INSERT OR IGNORE INTO ops_agent_backup_events(id,event_key,channel,agent_id,agent_name,contact_hash,contact_last4,outcome,reason,created_at) VALUES(?,?,'voice',?,?,?,?,'skipped','voice agent looked up the caller',?)", [id, 'voice-lookup:' + id, agent.id, agent.name, caller ? await contactHash(env, caller) : '', last4(caller), iso(now)]);
  return out({
    ok: true, active: true, agentFirstName: first,
    greeting: `Hi, thanks for calling AUAPW. This is ${first}'s AI assistant. ${first} is away right now, but I can help get you started.`,
    customer: customer.known ? { firstName: customer.firstName, vehicle: customer.vehicle, part: customer.part, requestStatus: customer.requestStatus, orderStatus: customer.orderStatus } : { known: false },
    rules: `Say you are an AI assistant if asked. Collect the vehicle year, make, model, the part and ZIP code. Never give prices, stock or delivery dates, never take card, bank or ID details, and never take a payment. Tell the caller ${first} will call back to confirm.`,
  });
}

/* ------------------------------------------------------------------ Gmail (runs from the cron) */
const header = (payload, name) => String((payload?.headers || []).find(h => String(h.name).toLowerCase() === name.toLowerCase())?.value || '').slice(0, 500);
const senderOf = from => (String(from).match(/<([^<>\s]+@[^<>\s]+)>/)?.[1] || String(from).match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/)?.[0] || '').toLowerCase();
/** Mail the AI must never answer: our own domains, the agent, no-reply senders, bulk and automatic mail. */
export function skipEmail(payload, agent, env) {
  const from = senderOf(header(payload, 'From')), domain = from.split('@')[1] || '';
  const extra = String(env?.AGENT_BACKUP_SKIP_DOMAINS || '').split(',').map(d => d.trim().toLowerCase()).filter(Boolean);
  if (!validEmail(from)) return 'no sender address';
  if (from === agent.gmail || from === agent.loginEmail) return 'from the agent';
  const own = String(agent.gmail || '').split('@')[1] || '', ownCompany = PUBLIC_MAIL.includes(own) ? '' : own;
  if ([...COMPANY_DOMAINS, ...extra, ownCompany].filter(Boolean).some(d => domain === d || domain.endsWith('.' + d))) return 'from the company';
  if (/^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|notifications?|bounce|alerts?)\b/i.test(from)) return 'automatic sender';
  if (header(payload, 'List-Unsubscribe') || /bulk|list|junk/i.test(header(payload, 'Precedence')) || (header(payload, 'Auto-Submitted') && !/^no$/i.test(header(payload, 'Auto-Submitted')))) return 'newsletter or automatic mail';
  return '';
}
export async function runAgentBackupEmail(env, { now = Date.now() } = {}) {
  const settings = await loadSettings(env), result = { checked: 0, replied: 0 };
  if (!settings.enabled || !settings.emailEnabled || !gmailConfigured(env)) return result;
  const roster = (await agentRoster(env, now)).filter(a => a.gmail && covered(a, now));
  for (const agent of roster) {
    if (result.checked >= BACKUP_LIMITS.emailsPerRun) break;
    const who = { id: agent.id, name: agent.name, role: agent.role };
    let token, me; try { ({ token, email: me } = await gmailAccess(env, who)); } catch { continue; }
    const since = Math.max(now - BACKUP_LIMITS.emailLookbackHours * 3600e3, Date.parse(agent.coverSince) || 0);
    let list; try { list = await gmailRequest(token, '/messages?' + new URLSearchParams({ q: 'in:inbox is:unread newer_than:1d -from:me -category:promotions -category:social -category:updates -category:forums', maxResults: '10' })); } catch { continue; }
    for (const { id: messageId } of list.messages || []) {
      if (result.checked >= BACKUP_LIMITS.emailsPerRun || !/^[A-Za-z0-9]{6,40}$/.test(String(messageId))) break;
      if (await softOne(env.OPS, 'SELECT 1 AS x FROM ops_agent_backup_events WHERE event_key=?', [`email:${agent.id}:${messageId}`])) continue;
      let message; try { message = await gmailRequest(token, `/messages/${messageId}?format=full`); } catch { continue; }
      if (Number(message.internalDate) < since) continue;
      result.checked++;
      const from = senderOf(header(message.payload, 'From'));
      const eventId = await claim(env, `email:${agent.id}:${messageId}`, 'email', agent, from); if (!eventId) continue;
      const skip = skipEmail(message.payload, agent, env); if (skip) { await finish(env, eventId, 'skipped', skip); continue; }
      const hash = await contactHash(env, from);
      if (await repliesSince(env, 'contact_hash=?', [hash], 24) >= settings.maxRepliesPerConversation) { await finish(env, eventId, 'handed_off', 'reply limit for this conversation reached, waiting for the agent', '', true); continue; }
      if (await repliesSince(env, '1=1', [], 24) >= settings.maxRepliesPerDay) { await finish(env, eventId, 'handed_off', 'daily AI reply limit reached', '', true); continue; }
      const full = messageText(message.payload), body = stripQuoted(full) || full;
      const reply = await composeReply(env, { agent, channel: 'email', message: body, customer: await customerContext(env, { email: from }), firstContact: true });
      if (!reply.text) { await finish(env, eventId, 'skipped', 'nothing to send'); continue; }
      const text = reply.text + emailSignature(agent.name), subject = header(message.payload, 'Subject') || 'Your parts request';
      const inReplyTo = header(message.payload, 'Message-ID');
      try {
        const raw = b64url(enc.encode(buildMime({ from: me, fromName: agent.name, to: from, subject: /^re:/i.test(subject) ? subject : 'Re: ' + subject, text, inReplyTo: /^<[^<>\s]{3,250}>$/.test(inReplyTo) ? inReplyTo : '' })));
        await gmailRequest(token, '/messages/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ raw, threadId: String(message.threadId || '') }) });
        await finish(env, eventId, reply.handoff ? 'handed_off' : 'replied', reply.problem ? `safe reply sent (${reply.problem})` : reply.source === 'ai' ? 'AI answered' : `${reply.source} reply sent`, text, true);
        result.replied++;
      } catch { await finish(env, eventId, 'handed_off', 'Gmail did not send the reply', '', true); }
    }
  }
  return result;
}
export async function runAgentBackupCron(env, options = {}) { try { return await runAgentBackupEmail(env, options); } catch { console.error(JSON.stringify({ event: 'agent_backup_email_failed' })); return null; } }

/* ------------------------------------------------------------------ CRM page API */
function setupStatus(env, origin) {
  const has = name => typeof env?.[name] === 'string' && env[name].length > 0;
  return {
    justcall: justcallConfigured(env), gmail: gmailConfigured(env), ai: typeof env?.AI?.run === 'function',
    voiceToken: has('AGENT_VOICE_TOKEN') && env.AGENT_VOICE_TOKEN.length >= 32,
    webhookUrl: String(origin || '') + WEBHOOK_PATH, voiceUrl: String(origin || '') + AGENT_VOICE_PATH,
  };
}
function publicAgent(a, { full }) {
  return { id: a.id, name: a.name, role: a.role, active: a.active, cover: a.cover, line: full ? a.line : (a.line ? '•••' + last4(a.line) : ''), lineSource: a.lineSource, gmail: a.gmail, gmailProblem: full ? a.gmailProblem : '', away: a.away, coveredNow: a.coveredNow, voiceKey: full ? a.voiceKey : '' };
}
function publicEvent(e) { return { id: e.id, channel: e.channel, agentId: e.agent_id, agentName: e.agent_name, contact: e.contact_last4 ? '•••• ' + e.contact_last4 : '', outcome: e.outcome, reason: e.reason, reply: e.reply, needsFollowUp: e.needs_follow_up === 1, followedUpAt: e.followed_up_at, at: e.created_at }; }

export async function getAgentBackup(env, user, origin, now = Date.now()) {
  const r = rank(user); if (r < 1) issue('Sign in to see the AI backup.', 401, 'AGENT_BACKUP_UNAUTHORIZED');
  const settings = await loadSettings(env), team = r >= 3, roster = await agentRoster(env, now);
  const agents = team ? roster : roster.filter(a => a.id === user.id);
  const events = (await soft(env.OPS, `SELECT * FROM ops_agent_backup_events WHERE reason<>'working' AND event_key NOT LIKE 'voice-lookup:%' ${team ? '' : 'AND agent_id=?'} ORDER BY created_at DESC LIMIT 100`, team ? [] : [user.id])) || [];
  const mine = team ? events : events.filter(e => e.agent_id === user.id);
  const day = mine.filter(e => e.created_at > iso(now - 86400e3));
  return {
    settings, setup: r >= 4 ? setupStatus(env, origin) : null, canManage: r >= 4, canSeeTeam: team,
    agents: agents.map(a => publicAgent(a, { full: r >= 4 })),
    today: { replied: day.filter(e => e.outcome === 'replied').length, handedOff: day.filter(e => e.outcome === 'handed_off').length, toFollowUp: mine.filter(e => e.needs_follow_up === 1 && !e.followed_up_at).length },
    events: mine.slice(0, 60).map(publicEvent),
  };
}
const bool = (v, d) => typeof v === 'boolean' ? v : d;
const whole = (v, d, min, max) => Number.isInteger(v) && v >= min && v <= max ? v : d;
export async function saveAgentBackupSettings(env, user, input) {
  if (rank(user) < 4) issue('Only administrators can change the AI backup.', 403, 'AGENT_BACKUP_FORBIDDEN');
  if (!input || typeof input !== 'object' || Object.keys(input).some(k => !['enabled', 'textsEnabled', 'missedCallsEnabled', 'emailEnabled', 'maxRepliesPerConversation', 'maxRepliesPerDay'].includes(k))) issue('This request contains unsupported fields.');
  const cur = await loadSettings(env);
  const next = { enabled: bool(input.enabled, cur.enabled), textsEnabled: bool(input.textsEnabled, cur.textsEnabled), missedCallsEnabled: bool(input.missedCallsEnabled, cur.missedCallsEnabled), emailEnabled: bool(input.emailEnabled, cur.emailEnabled), maxRepliesPerConversation: whole(input.maxRepliesPerConversation, cur.maxRepliesPerConversation, 1, 20), maxRepliesPerDay: whole(input.maxRepliesPerDay, cur.maxRepliesPerDay, 1, 1000) };
  await exec(env.OPS, 'INSERT INTO ops_agent_backup_settings(id,enabled,texts_enabled,missed_calls_enabled,email_enabled,max_replies_per_conversation,max_replies_per_day,updated_by,updated_at) VALUES(1,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,texts_enabled=excluded.texts_enabled,missed_calls_enabled=excluded.missed_calls_enabled,email_enabled=excluded.email_enabled,max_replies_per_conversation=excluded.max_replies_per_conversation,max_replies_per_day=excluded.max_replies_per_day,updated_by=excluded.updated_by,updated_at=excluded.updated_at', [next.enabled ? 1 : 0, next.textsEnabled ? 1 : 0, next.missedCallsEnabled ? 1 : 0, next.emailEnabled ? 1 : 0, next.maxRepliesPerConversation, next.maxRepliesPerDay, oneLine(user.name, 120), iso()]);
  try { await eventStatement(env, user, 'agent_backup_settings', 'comms', '', next.enabled ? 'on' : 'off', `AI backup ${next.enabled ? 'switched on' : 'switched off'} (texts ${next.textsEnabled ? 'on' : 'off'}, missed calls ${next.missedCallsEnabled ? 'on' : 'off'}, email ${next.emailEnabled ? 'on' : 'off'}).`).statement.run(); } catch { /* audit is best effort */ }
  return { ok: true, settings: await loadSettings(env) };
}
export async function saveAgentCover(env, user, input) {
  if (rank(user) < 4) issue('Only administrators can change an agent\'s AI backup.', 403, 'AGENT_BACKUP_FORBIDDEN');
  if (!input || typeof input !== 'object' || Object.keys(input).some(k => !['userId', 'cover', 'line', 'newVoiceKey'].includes(k))) issue('This request contains unsupported fields.');
  const roster = await agentRoster(env), agent = roster.find(a => a.id === String(input.userId || ''));
  if (!agent) issue('Choose a team member.', 404, 'AGENT_BACKUP_NOT_FOUND');
  if (!COVER_MODES.includes(input.cover)) issue('Choose when the AI should cover: off, when away, or always.');
  const line = input.line === undefined || input.line === '' ? '' : normalizePhone(input.line);
  if (input.line && !line) issue('Enter the agent\'s JustCall number with country code, for example +1 555 555 0100.');
  if (line && roster.some(a => a.id !== agent.id && a.line === line)) issue('Another team member already uses that number for AI backup.', 409, 'AGENT_BACKUP_LINE_TAKEN');
  const prior = await softOne(env.OPS, 'SELECT voice_key FROM ops_agent_backup_agents WHERE user_id=?', [agent.id]);
  const voiceKey = input.newVoiceKey === true || !prior?.voice_key ? hex(crypto.getRandomValues(new Uint8Array(12))) : prior.voice_key;
  await exec(env.OPS, 'INSERT INTO ops_agent_backup_agents(user_id,cover,justcall_line,voice_key,updated_by,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET cover=excluded.cover,justcall_line=excluded.justcall_line,voice_key=excluded.voice_key,updated_by=excluded.updated_by,updated_at=excluded.updated_at', [agent.id, input.cover, line, voiceKey, oneLine(user.name, 120), iso()]);
  try { await eventStatement(env, user, 'agent_backup_cover', 'comms', '', input.cover, `AI backup for ${agent.name} set to ${input.cover === 'away' ? 'when away' : input.cover}.`).statement.run(); } catch { /* best effort */ }
  return { ok: true, agent: publicAgent((await agentRoster(env)).find(a => a.id === agent.id), { full: true }) };
}
export async function markFollowedUp(env, user, input) {
  const r = rank(user); if (r < 1) issue('Sign in first.', 401, 'AGENT_BACKUP_UNAUTHORIZED');
  const id = String(input?.eventId || ''); if (!/^[a-f0-9-]{36}$/.test(id)) issue('Choose a conversation.');
  const row = await softOne(env.OPS, 'SELECT agent_id FROM ops_agent_backup_events WHERE id=?', [id]);
  if (!row) issue('That conversation is no longer listed.', 404, 'AGENT_BACKUP_NOT_FOUND');
  if (r < 3 && row.agent_id !== user.id) issue('You can only mark your own customers as followed up.', 403, 'AGENT_BACKUP_FORBIDDEN');
  await exec(env.OPS, "UPDATE ops_agent_backup_events SET followed_up_by=?,followed_up_at=? WHERE id=? AND followed_up_at=''", [oneLine(user.name, 120), iso(), id]);
  return { ok: true };
}
/** Try-it box for managers: shows what the AI would answer to a sample message. Never sends anything. */
export async function previewReply(env, user, input) {
  if (rank(user) < 3) issue('Only managers and administrators can test the AI backup.', 403, 'AGENT_BACKUP_FORBIDDEN');
  const channel = input?.channel === 'email' ? 'email' : 'sms', message = clean(input?.message, 2000);
  if (!message) issue('Write a sample customer message.');
  const roster = await agentRoster(env), agent = roster.find(a => a.id === String(input?.userId || '')) || { name: user.name, line: '', gmail: '' };
  const reply = await composeReply(env, { agent, channel, message, history: [], customer: { known: false }, firstContact: true });
  return { ok: true, sent: false, channel, reply: reply.text + (channel === 'email' && reply.text ? emailSignature(agent.name) : ''), source: reply.source, handoff: reply.handoff, problem: reply.problem || '' };
}

export async function handleAgentBackupApi(request, env, user, url, { json, body, headers }) {
  const path = url.pathname; if (!path.startsWith('/api/agent-backup')) return null;
  const send = (data, status = 200) => json(data, status, headers);
  try {
    if (request.method === 'GET' && path === '/api/agent-backup') return send(await getAgentBackup(env, user, url.origin));
    if (request.method !== 'POST') return send({ error: 'Not found.' }, 404);
    if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return send({ error: 'Send a JSON request.' }, 415);
    const input = await body(request, 8192);
    if (path === '/api/agent-backup/settings') return send(await saveAgentBackupSettings(env, user, input));
    if (path === '/api/agent-backup/agent') return send(await saveAgentCover(env, user, input));
    if (path === '/api/agent-backup/followed-up') return send(await markFollowedUp(env, user, input));
    if (path === '/api/agent-backup/preview') return send(await previewReply(env, user, input));
    return send({ error: 'Not found.' }, 404);
  } catch (error) {
    if (error?.agentBackup) return send({ error: error.message, code: error.code }, Number(error.status) || 400);
    throw error;
  }
}
