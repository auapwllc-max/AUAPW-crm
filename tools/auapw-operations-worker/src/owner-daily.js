/** Admin Popat's owner report: one daily report to the owner and a spoken report by phone.
 *
 * Daily report: every morning (default 9 AM India time) Admin Popat builds a report of the
 * previous business day (Asia/Kolkata): money (website sales, invoice payments, what is still
 * owed, refunds and chargebacks), sales and team results, calls, problems that need the owner,
 * setup gaps, and what changed in the CRM. It is kept in OPS, shown on the Owner alerts page,
 * texted to the owner by JustCall (short version) and, when email is set up, emailed in full.
 *
 * Phone report: JustCall's API cannot answer a call, so the owner's line runs JustCall's AI Voice
 * Agent. Its "before call" custom action calls GET /voice/owner-briefing with the caller number
 * and a shared secret; this module answers with a spoken report the agent reads out. Only the
 * owner's own number (OWNER_PHONE) gets a report, and a PIN can be required as well.
 *
 * Privacy: counts, money totals and staff first names only. Customer names, emails, phone
 * numbers, addresses, VINs and tracking numbers are never selected. Secret values and phone
 * numbers are never returned, stored or logged. */
import { rank, policy } from './data.js';
import { buildOwnerReport, sendJustCallSms, secretStatus, staffLabel, businessDay, getSystemHealth } from './owner-alerts.js';
import { getDashboardMetrics } from './dashboard-metrics.js';
import { justcallConfigured, summarizeCalls, normalizePhone, JUSTCALL_API } from './comms.js';
import { sendEmail, emailConfigured, validEmail } from './mailer.js';
import { AI_MODEL, reserveBudget } from './ai.js';
import { brandClean } from './assistant-scope.js';
import { TEAM_LABELS, OVERSIGHT_TEAMS } from './oversight.js';
import { RELEASE_NOTES } from './release-notes.js';

export const VOICE_PATH = '/voice/owner-briefing';
export const DAILY_SECRETS = Object.freeze({
  sms: ['JUSTCALL_API_KEY', 'JUSTCALL_API_SECRET', 'JUSTCALL_FROM_NUMBER', 'OWNER_PHONE'],
  voice: ['OWNER_VOICE_TOKEN', 'OWNER_PHONE'],
  voiceOptional: ['OWNER_VOICE_PIN'],
  email: ['RESEND_API_KEY', 'CRM_EMAIL_FROM', 'OWNER_EMAIL'],
});
export const DAILY_LIMITS = Object.freeze({ smsChars: 640, fullChars: 6000, spokenChars: 3000, manualSendsPerDay: 3, lateHours: 6, voicePerDay: 30, voiceRefusalsPerHour: 10, voiceRefusalsPerDay: 20, aiTimeoutMs: 20000, summaryChars: 900 });
const SETTINGS_KEY = 'ownerDaily', SEEN_KEY = 'ownerReleaseNotesSeen';
const DEFAULT_SETTINGS = Object.freeze({ enabled: true, hour: 9, revision: 0, updatedAt: null, updatedBy: '' });
const STORAGE_MESSAGE = 'Owner report storage is not set up yet. An administrator must apply owner-daily-schema.sql to the operations database.';
const MINUTE = 60000, HOUR = 3600000, IST = 330 * MINUTE;
const SYSTEM_USER = Object.freeze({ id: 'system', name: 'Admin Popat', role: 'admin' });

/* ---------------------------------------------------------------- helpers */
function issue(message, status = 400, code = 'OWNER_DAILY_INVALID') { const e = new Error(message); e.status = status; e.code = code; e.ownerDaily = true; throw e; }
function admin(user) { if (!user || typeof user.id !== 'string' || !user.id) issue('Sign in to use the owner report.', 401, 'OWNER_DAILY_UNAUTHORIZED'); if (rank(user) < 4) issue('Only administrators can open the owner report.', 403, 'OWNER_DAILY_FORBIDDEN'); }
function object(value) { return value && typeof value === 'object' && !Array.isArray(value); }
function fields(value, allowed) { if (!object(value) || Object.keys(value).some(key => !allowed.includes(key))) issue('This request contains unsupported fields.'); }
async function optional(db, sql, params = []) { try { if (typeof db?.prepare !== 'function') return null; return (await db.prepare(sql).bind(...params).all()).results || []; } catch { return null; } }
async function optionalOne(db, sql, params = []) { const list = await optional(db, sql, params); return list ? list[0] || null : null; }
async function exec(db, sql, params = []) { try { if (typeof db?.prepare !== 'function') return null; return await db.prepare(sql).bind(...params).run(); } catch { return null; } }
const iso = time => new Date(time).toISOString();
const count = value => { const n = Number(value); return Number.isSafeInteger(n) && n >= 0 ? n : 0; };
const cents = value => { const n = Number(value); return Number.isFinite(n) ? Math.round(n) : 0; };
export const dollars = value => value === null || value === undefined ? 'unknown' : (value < 0 ? '-$' : '$') + (Math.abs(Number(value)) / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
const plural = (n, word, many = word + 's') => `${n} ${n === 1 ? word : many}`;
function secret(env, name) { const value = env?.[name]; if (typeof value !== 'string') return null; const text = value.trim(); return text && text.length <= 500 && !/[\u0000-\u001f\u007f]/.test(text) ? text : null; }
function hasAll(env, names) { return names.every(name => !!secret(env, name)); }
/** The business day's start and end (Asia/Kolkata) as ISO times. */
export function dayRange(day) { if (typeof day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day + 'T00:00:00Z'))) issue('Choose a valid day.'); const start = Date.parse(day + 'T00:00:00Z') - IST; return { start: iso(start), end: iso(start + 24 * HOUR) }; }
/** The day the morning report covers: yesterday in India time. */
export function reportDay(now = Date.now()) { return businessDay(now - 24 * HOUR); }
export function istHour(now = Date.now()) { return new Date(now + IST).getUTCHours(); }
function dayLabel(day) { return new Date(day + 'T00:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }); }
function clock(time) { try { return new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }).format(new Date(time)); } catch { return ''; } }

/* ---------------------------------------------------------------- settings */
function cleanSettings(value) {
  if (!object(value)) return { ...DEFAULT_SETTINGS };
  const hour = Number.isInteger(value.hour) && value.hour >= 0 && value.hour <= 23 ? value.hour : DEFAULT_SETTINGS.hour;
  const revision = Number.isSafeInteger(value.revision) && value.revision >= 0 ? value.revision : 0;
  return { enabled: value.enabled !== false, hour, revision, updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt.slice(0, 40) : null, updatedBy: typeof value.updatedBy === 'string' ? value.updatedBy.slice(0, 200) : '' };
}
export async function readDailySettings(env) {
  try { if (typeof env?.OPS?.prepare !== 'function') throw 0; const row = await env.OPS.prepare('SELECT value FROM settings WHERE key=?').bind(SETTINGS_KEY).first(); let parsed = null; try { parsed = JSON.parse(row?.value || 'null'); } catch { parsed = null; } return { ...cleanSettings(parsed), storageReady: true }; }
  catch { return { ...DEFAULT_SETTINGS, storageReady: false }; }
}
export async function saveDailySettings(env, user, input, { verifySession, now = Date.now() } = {}) {
  admin(user); fields(input, ['expectedRevision', 'enabled', 'hour']);
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) issue('Reload the owner report settings before saving.');
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') issue('Choose on or off.');
  if (input.hour !== undefined && (!Number.isInteger(input.hour) || input.hour < 0 || input.hour > 23)) issue('Choose an hour from 0 to 23, India time.');
  if (input.enabled === undefined && input.hour === undefined) issue('Choose a setting to change.');
  if (typeof verifySession !== 'function') issue('Your current sign-in must be verified before saving.', 401, 'OWNER_DAILY_SESSION_CHANGED');
  const current = await verifySession(); if (!current || current.id !== user.id || current.role !== user.role) issue('Your account or role changed. Reload before saving.', 403, 'OWNER_DAILY_SESSION_CHANGED');
  const saved = await readDailySettings(env); if (!saved.storageReady) issue('Operations storage is unavailable.', 503, 'OWNER_DAILY_STORAGE');
  if (saved.revision !== input.expectedRevision) issue('Owner report settings changed. Reload and try again.', 409, 'OWNER_DAILY_CONFLICT');
  const time = iso(now), next = { enabled: input.enabled === undefined ? saved.enabled : input.enabled, hour: input.hour === undefined ? saved.hour : input.hour, revision: saved.revision + 1, updatedAt: time, updatedBy: user.id };
  try {
    await env.OPS.batch([
      env.OPS.prepare("INSERT INTO settings(key,value,updated_by,updated_at) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_by=excluded.updated_by,updated_at=excluded.updated_at WHERE COALESCE(json_extract(settings.value,'$.revision'),0)=?").bind(SETTINGS_KEY, JSON.stringify(next), user.id, time, saved.revision),
      env.OPS.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) VALUES(?,?,?,?,'owner_daily_settings_changed','owner','owner-daily','saved',?,?)").bind(crypto.randomUUID(), user.id, String(user.name || '').slice(0, 200), user.role, JSON.stringify({ enabled: next.enabled, hour: next.hour }), time),
    ]);
  } catch { issue('Owner report settings could not be saved. Reload and try again.', 503, 'OWNER_DAILY_STORAGE'); }
  const after = await readDailySettings(env); if (after.revision !== next.revision) issue('Owner report settings changed. Reload and try again.', 409, 'OWNER_DAILY_CONFLICT');
  const { storageReady, ...settings } = after; return { ok: true, settings };
}

/** Which ways of reaching the owner are ready. Names and states only, never values. */
export function deliveryStatus(env) {
  const phoneOk = !!normalizePhone(secret(env, 'OWNER_PHONE')) && !!normalizePhone(secret(env, 'JUSTCALL_FROM_NUMBER'));
  const pin = secret(env, 'OWNER_VOICE_PIN'), token = secret(env, 'OWNER_VOICE_TOKEN');
  return {
    sms: { ready: hasAll(env, DAILY_SECRETS.sms) && phoneOk, secrets: secretStatus(env, DAILY_SECRETS.sms) },
    email: { ready: emailConfigured(env) && validEmail(secret(env, 'OWNER_EMAIL')), secrets: secretStatus(env, DAILY_SECRETS.email) },
    voice: { ready: !!token && token.length >= 32 && !!normalizePhone(secret(env, 'OWNER_PHONE')), pinRequired: !!pin && /^\d{4,8}$/.test(pin), path: VOICE_PATH, secrets: secretStatus(env, [...DAILY_SECRETS.voice, ...DAILY_SECRETS.voiceOptional]) },
  };
}

/* ---------------------------------------------------------------- gathering */
async function moneyFor(env, { day, start, end, now }) {
  const [paymentsDay, invoicesDay, open, overdue, casesOpened, openCases, refundsPaid] = await Promise.all([
    optionalOne(env.OPS, 'SELECT COALESCE(SUM(amount_cents),0) AS v,COUNT(*) AS n FROM ops_invoice_payments WHERE substr(received_at,1,10)=?', [day]),
    optionalOne(env.OPS, "SELECT COALESCE(SUM(total_cents),0) AS v,COUNT(*) AS n FROM ops_invoices WHERE created_at>=? AND created_at<? AND status<>'void'", [start, end]),
    optionalOne(env.OPS, "SELECT COALESCE(SUM(total_cents-paid_cents),0) AS v,COUNT(*) AS n FROM ops_invoices WHERE status IN ('sent','partial')"),
    optionalOne(env.OPS, "SELECT COALESCE(SUM(total_cents-paid_cents),0) AS v,COUNT(*) AS n FROM ops_invoices WHERE status IN ('sent','partial') AND due_date<>'' AND due_date<?", [businessDay(now)]),
    optional(env.OPS, 'SELECT kind,COUNT(*) AS n FROM ops_order_cases WHERE created_at>=? AND created_at<? GROUP BY kind', [start, end]),
    optional(env.OPS, "SELECT kind,COUNT(*) AS n FROM ops_order_cases WHERE status IN ('open','waiting_customer','waiting_yard') GROUP BY kind"),
    optionalOne(env.OPS, "SELECT COALESCE(SUM(customer_refund_cents),0) AS v,COUNT(*) AS n FROM ops_order_cases WHERE closed_at>=? AND closed_at<? AND customer_refund_cents>0", [start, end]),
  ]);
  let website = null;
  try {
    const period = day.slice(0, 7) === businessDay(now).slice(0, 7) ? 'this_month' : 'last_month';
    const metrics = await getDashboardMetrics(env, SYSTEM_USER, { period, now });
    const month = period === 'this_month' ? metrics.current : metrics.previous, entry = (month?.daily || []).find(row => row.date === day);
    const thisMonth = metrics.current?.financials;
    website = {
      dayRevenueCents: entry && entry.paidRevenueCents !== null ? cents(entry.paidRevenueCents) : null,
      dayRefundsCents: entry && entry.refundsCents !== null ? cents(entry.refundsCents) : null,
      monthRevenueCents: thisMonth?.available ? cents(thisMonth.paidRevenueCents) : null,
      monthMarginCents: thisMonth?.margin && Number.isFinite(Number(thisMonth.margin.amountCents)) ? cents(thisMonth.margin.amountCents) : null,
      monthOrders: Number.isFinite(Number(metrics.current?.source?.orders?.total)) ? count(metrics.current.source.orders.total) : null,
    };
  } catch { website = null; }
  const kinds = rows => rows ? Object.fromEntries(rows.map(row => [String(row.kind), count(row.n)])) : null;
  return {
    website,
    invoices: paymentsDay || invoicesDay || open ? {
      paidCents: paymentsDay ? cents(paymentsDay.v) : null, payments: paymentsDay ? count(paymentsDay.n) : null,
      issuedCents: invoicesDay ? cents(invoicesDay.v) : null, issued: invoicesDay ? count(invoicesDay.n) : null,
      outstandingCents: open ? cents(open.v) : null, openCount: open ? count(open.n) : null,
      overdueCents: overdue ? cents(overdue.v) : null, overdueCount: overdue ? count(overdue.n) : null,
    } : null,
    cases: casesOpened || openCases ? { opened: kinds(casesOpened), open: kinds(openCases), refundsPaidCents: refundsPaid ? cents(refundsPaid.v) : null, refundsPaid: refundsPaid ? count(refundsPaid.n) : null } : null,
  };
}

async function teamFor(env, { day, start, end }) {
  const [shifts, members, stages, dayReports] = await Promise.all([
    optional(env.OPS, 'SELECT user_id,user_name,user_role,counts_json FROM ops_shift_reports WHERE day=? LIMIT 500', [day]),
    optional(env.OPS, 'SELECT user_id,team,is_manager FROM ops_team_members'),
    optional(env.OPS, "SELECT outcome,COUNT(*) AS n FROM events WHERE action='pipeline_stage_changed' AND created_at>=? AND created_at<? AND outcome IN ('won','lost','quote_sent','payment_pending') GROUP BY outcome", [start, end]),
    optionalOne(env.OPS, 'SELECT COUNT(*) AS n FROM ops_team_chat_messages WHERE request_id LIKE ?', [`dayreport:${day}:%`]),
  ]);
  if (!shifts && !stages) return null;
  const teams = Object.fromEntries(OVERSIGHT_TEAMS.map(key => [key, { label: TEAM_LABELS[key], people: 0, actions: 0, stageMoves: 0, warnings: 0 }]));
  const people = [];
  for (const row of shifts || []) {
    let c = {}; try { c = JSON.parse(row.counts_json) || {}; } catch { c = {}; }
    const actions = count(c.actions); if (!actions) continue;
    const own = (members || []).filter(m => m.user_id === row.user_id).map(m => m.team).filter(team => OVERSIGHT_TEAMS.includes(team));
    for (const team of own.length ? [own[0]] : []) { const t = teams[team]; t.people++; t.actions += actions; t.stageMoves += count(c.stageMoves); t.warnings += count(c.warnings) + count(c.blocks); }
    people.push({ name: staffLabel(row.user_name), team: own[0] || '', actions, stageMoves: count(c.stageMoves), handoffs: count(c.handoffSteps), warnings: count(c.warnings) + count(c.blocks) });
  }
  people.sort((a, b) => (b.stageMoves + b.handoffs) - (a.stageMoves + a.handoffs) || b.actions - a.actions || a.name.localeCompare(b.name));
  const stage = key => stages ? count(stages.find(row => row.outcome === key)?.n) : null;
  return { activePeople: people.length, teams: Object.values(teams).filter(t => t.people), top: people.slice(0, 3).map(p => ({ name: p.name, team: TEAM_LABELS[p.team] || '', stageMoves: p.stageMoves, handoffs: p.handoffs })), mostWarnings: people.filter(p => p.warnings >= 3).sort((a, b) => b.warnings - a.warnings).slice(0, 3).map(p => ({ name: p.name, warnings: p.warnings })), won: stage('won'), lost: stage('lost'), quotesSent: stage('quote_sent'), dayReportsPosted: dayReports ? count(dayReports.n) : null };
}

/** Calls for a time window from JustCall, when the company key is set. Never throws. */
export async function callsFor(env, { start, end, fetcher = globalThis.fetch } = {}) {
  if (!justcallConfigured(env) || typeof fetcher !== 'function') return { connected: false };
  const fmt = time => iso(time).slice(0, 19).replace('T', ' '), rows = [];
  try {
    for (let page = 0; page < 3; page++) {
      const response = await fetcher(JUSTCALL_API + '/calls?' + new URLSearchParams({ from_datetime: fmt(Date.parse(start)), to_datetime: fmt(Date.parse(end)), per_page: '100', page: String(page), order: 'desc', sort: 'datetime' }), { headers: { authorization: `${env.JUSTCALL_API_KEY}:${env.JUSTCALL_API_SECRET}`, accept: 'application/json' }, signal: AbortSignal.timeout ? AbortSignal.timeout(12000) : undefined });
      if (!response?.ok) return { connected: true, available: false };
      const data = await response.json().catch(() => null), list = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : [];
      rows.push(...list); if (list.length < 100) break;
    }
  } catch { return { connected: true, available: false }; }
  const { total, agents } = summarizeCalls(rows);
  return { connected: true, available: true, total: { calls: total.calls, incoming: total.incoming, outgoing: total.outgoing, missed: total.missed, talkMinutes: Math.round(total.talkSeconds / 60) }, agents: agents.filter(a => a.agent !== 'Not answered by an agent').slice(0, 5).map(a => ({ name: staffLabel(a.agent), calls: a.calls, missed: a.missed })) };
}

/** Setup gaps the owner should know about: features that cannot work yet, schemas not applied, a stopped scheduler. */
async function setupFor(env, now) {
  const gaps = [];
  if (!hasAll(env, ['JUSTCALL_API_KEY', 'JUSTCALL_API_SECRET'])) gaps.push('JustCall is not connected, so calls, texts and call monitoring are off.');
  if (!hasAll(env, ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'])) gaps.push('Gmail sign-in keys are missing, so the team cannot connect Gmail.');
  if (!secret(env, 'OWNER_PHONE') || !secret(env, 'JUSTCALL_FROM_NUMBER')) gaps.push('Your phone number or the CRM\'s JustCall line is not set, so texts to you cannot go out.');
  if (!secret(env, 'OWNER_VOICE_TOKEN')) gaps.push('The phone report is not set up yet.');
  let schemas = [], schedulerAt = null;
  try {
    const health = await getSystemHealth(env, SYSTEM_USER, { now });
    schemas = (health.schemas || []).filter(row => row.status !== 'applied').map(row => row.label);
    schedulerAt = health.cron?.assistantSchedulerLastRunAt || null;
  } catch { /* health is optional */ }
  if (schemas.length) gaps.push(`${plural(schemas.length, 'database part')} not set up: ${schemas.slice(0, 4).join(', ')}${schemas.length > 4 ? ' and more' : ''}.`);
  if (schedulerAt && now - Date.parse(String(schedulerAt).replace(' ', 'T') + (/Z$/.test(schedulerAt) ? '' : 'Z')) > 2 * HOUR) gaps.push('The assistant scheduler has not run for over 2 hours.');
  return gaps;
}

async function seenNotes(env) { const row = await optionalOne(env.OPS, 'SELECT value FROM settings WHERE key=?', [SEEN_KEY]); try { const list = JSON.parse(row?.value || '[]'); return Array.isArray(list) ? list.filter(id => typeof id === 'string') : []; } catch { return []; } }
async function markNotesSeen(env, ids, now) { if (!ids.length) return; const seen = [...new Set([...(await seenNotes(env)), ...ids])].slice(-200); await exec(env.OPS, "INSERT INTO settings(key,value,updated_by,updated_at) VALUES(?,?,'system:owner-daily',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_by=excluded.updated_by,updated_at=excluded.updated_at", [SEEN_KEY, JSON.stringify(seen), iso(now)]); }

/** What needs the owner, most urgent first. Plain sentences, counts only. */
export function problemsFrom(report) {
  const out = [], a = report.activity || {}, m = report.money || {}, t = report.team || {};
  for (const e of (a.escalations || []).slice(0, 3)) out.push(`${e.agent} (${TEAM_LABELS[e.team] || 'no team'}) had ${e.count} pipeline warnings in 24 hours.`);
  const cb = m.cases?.open?.chargeback || 0; if (cb) out.push(`${plural(cb, 'chargeback')} open.`);
  if (m.invoices?.overdueCount) out.push(`${plural(m.invoices.overdueCount, 'invoice')} overdue, ${dollars(m.invoices.overdueCents)} owed.`);
  if (a.logistics?.newExceptions) out.push(`${plural(a.logistics.newExceptions, 'new shipping problem')}; ${a.logistics.exceptions} open in total.`);
  if (a.logistics?.openClaims) out.push(`${plural(a.logistics.openClaims, 'freight claim')} open.`);
  if (report.calls?.available && report.calls.total.missed) out.push(`${plural(report.calls.total.missed, 'missed call')}.`);
  for (const p of t.mostWarnings || []) if (!(a.escalations || []).some(e => e.agent === p.name)) out.push(`${p.name} had ${p.warnings} warnings or blocks.`);
  if (a.ai?.failed) out.push(`${plural(a.ai.failed, 'AI analysis', 'AI analyses')} failed.`);
  return out.slice(0, 8);
}

/* ---------------------------------------------------------------- report */
/** Builds the report for one business day. Every part is independent: a part that cannot be read is null (unknown), never zero. */
export async function buildDailyReport(env, { day, now = Date.now(), fetcher = globalThis.fetch, ai = true, notes = 'unseen' } = {}) {
  const target = day || reportDay(now), { start, end } = dayRange(target);
  const [activity, money, team, calls, setup, seen] = await Promise.all([
    buildOwnerReport(env, { since: start, until: end, now }).catch(() => null),
    moneyFor(env, { day: target, start, end, now }).catch(() => null),
    teamFor(env, { day: target, start, end }).catch(() => null),
    callsFor(env, { start, end, fetcher }),
    setupFor(env, now).catch(() => []),
    notes === 'unseen' ? seenNotes(env) : Promise.resolve([]),
  ]);
  const changes = RELEASE_NOTES.filter(note => notes === 'all' ? note.date === target : !seen.includes(note.id)).map(note => ({ id: note.id, text: note.text }));
  const report = { day: target, from: start, to: end, generatedAt: iso(now), activity, money, team, calls, setup, changes };
  report.problems = problemsFrom(report);
  report.summary = fallbackSummary(report); report.writtenBy = 'Admin Popat (counts)';
  if (ai) { const written = await writeSummary(env, report); if (written) { report.summary = written; report.writtenBy = 'Admin Popat (AI)'; } }
  return report;
}

/** The plain summary used when the AI is off or unavailable. */
export function fallbackSummary(r) {
  const a = r.activity || {}, w = r.money?.website, inv = r.money?.invoices, t = r.team;
  const parts = [];
  const sold = [w?.dayRevenueCents !== null && w?.dayRevenueCents !== undefined ? `${dollars(w.dayRevenueCents)} in website sales` : null, inv?.paidCents ? `${dollars(inv.paidCents)} in invoice payments` : null].filter(Boolean);
  parts.push(sold.length ? `Money in on ${dayLabel(r.day)}: ${sold.join(' and ')}.` : `Money figures for ${dayLabel(r.day)} are not available.`);
  if (a.newLeads !== null && a.newLeads !== undefined) parts.push(`${plural(a.newLeads, 'new lead')} and ${plural(a.newOrders ?? 0, 'new order')}${t?.won !== null && t?.won !== undefined ? `; ${t.won} won, ${t.lost} lost` : ''}.`);
  if (t) parts.push(t.activePeople ? `${plural(t.activePeople, 'person', 'people')} worked in the CRM${t.top[0] ? `; ${t.top[0].name} moved the most work` : ''}.` : 'Nobody worked in the CRM that day.');
  parts.push(r.problems.length ? `${plural(r.problems.length, 'thing')} need${r.problems.length === 1 ? 's' : ''} you: ${r.problems[0]}` : 'Nothing urgent needs you.');
  return parts.join(' ');
}
async function writeSummary(env, report) {
  let timer;
  try {
    if (typeof env?.AI?.run !== 'function' || !(await policy(env)).enabled || !(await reserveBudget(env).catch(() => null))) return null;
    const facts = { day: dayLabel(report.day), activity: report.activity, money: report.money, team: report.team, calls: report.calls, problems: report.problems, setupGaps: report.setup, crmChanges: report.changes.map(c => c.text) };
    const system = 'You are Admin Popat, the AUAPW owner\'s assistant. Write the owner\'s morning summary of the business day from the facts given. Use 4 to 6 short sentences in plain English: money first, then sales and the team, then anything that needs the owner, then CRM changes. Use only the facts and say when a figure is unknown. Money is in cents in the facts; write it as dollars. Do not mention customers by name or any contact details. Plain text, no lists, no markdown.';
    const run = env.AI.run(AI_MODEL, { messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(facts) }], temperature: 0.2, max_tokens: 400, stream: false });
    const output = await Promise.race([run, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), DAILY_LIMITS.aiTimeoutMs); })]);
    const text = typeof output?.response === 'string' ? output.response : null; if (!text) return null;
    const clean = brandClean(env, text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[*#`]/g, '').replace(/\s+/g, ' ').trim()).slice(0, DAILY_LIMITS.summaryChars);
    return clean.length >= 40 ? clean : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

const unknown = value => value === null || value === undefined ? 'n/a' : String(value);
/** Short text for the owner's phone. */
export function dailySmsText(r) {
  const a = r.activity || {}, w = r.money?.website, inv = r.money?.invoices, t = r.team, c = r.calls;
  const lines = [`Admin Popat: ${dayLabel(r.day)} report`];
  lines.push(`Money: web ${w ? dollars(w.dayRevenueCents) : 'n/a'}, invoices paid ${inv ? dollars(inv.paidCents) : 'n/a'}; owed ${inv ? dollars(inv.outstandingCents) : 'n/a'}${inv?.overdueCount ? ` (${inv.overdueCount} overdue)` : ''}`);
  lines.push(`Sales: leads ${unknown(a.newLeads)}, orders ${unknown(a.newOrders)}${t ? `, won ${unknown(t.won)}, lost ${unknown(t.lost)}` : ''}`);
  if (t) lines.push(`Team: ${t.activePeople} active${t.top.length ? '; top ' + t.top.map(p => p.name).join(', ') : ''}`);
  lines.push(c?.available ? `Calls: ${c.total.calls}, missed ${c.total.missed}` : 'Calls: JustCall not connected');
  lines.push(r.problems.length ? `Needs you (${r.problems.length}): ${r.problems[0]}` : 'Nothing urgent');
  if (r.changes?.length) lines.push(`CRM: ${plural(r.changes.length, 'change')} went live`);
  lines.push('Full report: CRM > Owner alerts > Daily report');
  const text = lines.join('\n');
  return text.length <= DAILY_LIMITS.smsChars ? text : text.slice(0, DAILY_LIMITS.smsChars - 1) + '…';
}
/** The full report as plain text, for the page and the email. */
export function dailyFullText(r) {
  const a = r.activity || {}, w = r.money?.website, inv = r.money?.invoices, cases = r.money?.cases, t = r.team, c = r.calls;
  const out = [`AUAPW daily report for ${dayLabel(r.day)} (India time)`, '', r.summary, '', 'MONEY'];
  if (w) out.push(`- Website sales: ${dollars(w.dayRevenueCents)} (refunds ${dollars(w.dayRefundsCents)}). This month so far: ${dollars(w.monthRevenueCents)} sales, ${unknown(w.monthOrders)} orders, known-cost margin ${dollars(w.monthMarginCents)}.`); else out.push('- Website sales: not available.');
  if (inv) out.push(`- Invoices: ${plural(inv.payments ?? 0, 'payment')} received for ${dollars(inv.paidCents)}; ${plural(inv.issued ?? 0, 'invoice')} issued for ${dollars(inv.issuedCents)}. Still owed: ${dollars(inv.outstandingCents)} on ${plural(inv.openCount ?? 0, 'invoice')}, ${dollars(inv.overdueCents)} overdue.`);
  if (cases) out.push(`- After-sale cases opened: ${Object.entries(cases.opened || {}).map(([k, n]) => `${n} ${k.replace(/_/g, ' ')}`).join(', ') || 'none'}. Open now: ${Object.entries(cases.open || {}).map(([k, n]) => `${n} ${k.replace(/_/g, ' ')}`).join(', ') || 'none'}. Refunds paid: ${dollars(cases.refundsPaidCents)}.`);
  out.push('', 'SALES AND TEAM', `- New leads ${unknown(a.newLeads)}, new orders ${unknown(a.newOrders)}, stage moves ${unknown(a.stageMoves)}.`);
  if (t) {
    out.push(`- Won ${unknown(t.won)}, lost ${unknown(t.lost)}, quotes sent ${unknown(t.quotesSent)}. ${plural(t.activePeople, 'person', 'people')} active; ${unknown(t.dayReportsPosted)} day reports posted in the team chat.`);
    for (const team of t.teams) out.push(`- ${team.label}: ${plural(team.people, 'person', 'people')}, ${team.actions} actions, ${team.stageMoves} stage moves, ${team.warnings} warnings.`);
    if (t.top.length) out.push(`- Moved the most work: ${t.top.map(p => `${p.name}${p.team ? ` (${p.team})` : ''}`).join(', ')}.`);
  }
  out.push(`- Pre-check warnings ${unknown(a.warnings)}, blocks ${unknown(a.blocks)}. AI analyses ${a.ai ? `${a.ai.completed} done, ${a.ai.failed} failed` : 'n/a'}.`);
  out.push('', 'CALLS', c?.available ? `- ${c.total.calls} calls (${c.total.incoming} in, ${c.total.outgoing} out), ${c.total.missed} missed, ${c.total.talkMinutes} minutes talking.${c.agents.length ? ' ' + c.agents.map(x => `${x.name} ${x.calls}`).join(', ') + '.' : ''}` : c?.connected ? '- JustCall did not answer, so calls are unknown.' : '- JustCall is not connected yet.');
  out.push('', 'NEEDS YOU', ...(r.problems.length ? r.problems.map(p => '- ' + p) : ['- Nothing urgent.']));
  out.push('', 'SETUP AND MAINTENANCE', ...(r.setup?.length ? r.setup.map(p => '- ' + p) : ['- Everything is set up.']));
  out.push('', 'WHAT CHANGED IN THE CRM', ...(r.changes?.length ? r.changes.map(x => '- ' + x.text) : ['- No changes went live.']));
  out.push('', `Written by ${r.writtenBy}. Counts and totals only; no customer details.`);
  return out.join('\n').slice(0, DAILY_LIMITS.fullChars);
}

/* ---------------------------------------------------------------- storage */
async function storeReport(env, report, now) {
  const time = iso(now);
  return exec(env.OPS, "INSERT INTO ops_owner_daily_reports(day,status,report_json,summary,written_by,sms_status,sms_reason,email_status,created_at,updated_at) VALUES(?,'ready',?,?,?,'pending','','pending',?,?) ON CONFLICT(day) DO UPDATE SET status='ready',report_json=excluded.report_json,summary=excluded.summary,written_by=excluded.written_by,updated_at=excluded.updated_at", [report.day, JSON.stringify(report), report.summary.slice(0, 2000), report.writtenBy.slice(0, 60), time, time]);
}
async function logSend(env, { day, channel, status, reason = '', kind, actorId = '' }, now) {
  await exec(env.OPS, 'INSERT INTO ops_owner_daily_sends(id,day,channel,kind,status,reason,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?)', [crypto.randomUUID(), day, channel, kind, status, String(reason).slice(0, 60), String(actorId).slice(0, 200), iso(now)]);
  await exec(env.OPS, `UPDATE ops_owner_daily_reports SET ${channel === 'sms' ? 'sms_status=?,sms_reason=?' : 'email_status=?,email_reason=?'},updated_at=? WHERE day=?`, [status, String(reason).slice(0, 60), iso(now), day]);
}
/** Texts and emails one stored report. Each channel is skipped, not failed, when it is not set up. */
async function deliver(env, report, { now, fetcher, kind, actorId = '', late = false }) {
  const status = deliveryStatus(env), out = {};
  if (late) { await logSend(env, { day: report.day, channel: 'sms', status: 'skipped', reason: 'late', kind, actorId }, now); out.sms = 'skipped'; }
  else if (!status.sms.ready) { await logSend(env, { day: report.day, channel: 'sms', status: 'skipped', reason: 'not_configured', kind, actorId }, now); out.sms = 'skipped'; }
  else { const sent = await sendJustCallSms(env, dailySmsText(report), { fetcher }); await logSend(env, { day: report.day, channel: 'sms', status: sent.status, reason: sent.reason, kind, actorId }, now); out.sms = sent.status; }
  if (!status.email.ready) { await logSend(env, { day: report.day, channel: 'email', status: 'skipped', reason: 'not_configured', kind, actorId }, now); out.email = 'skipped'; }
  else { const sent = await sendEmail(env, { to: secret(env, 'OWNER_EMAIL'), subject: `AUAPW daily report: ${dayLabel(report.day)}`, text: dailyFullText(report) }); const state = sent.status === 'sent' ? 'sent' : 'failed'; await logSend(env, { day: report.day, channel: 'email', status: state, reason: state === 'sent' ? '' : 'provider_error', kind, actorId }, now); out.email = state; }
  return out;
}

/** Scheduled (every 15 minutes): builds and sends yesterday's report once, at or after the chosen hour. */
export async function runOwnerDailyCron(env, { now = Date.now(), fetcher = globalThis.fetch } = {}) {
  const settings = await readDailySettings(env);
  if (!settings.storageReady) return { state: 'storage_unavailable' };
  if (!settings.enabled) return { state: 'off' };
  const hour = istHour(now); if (hour < settings.hour) return { state: 'not_due' };
  const day = reportDay(now), time = iso(now);
  // Claim the day first so two runs never build or text it twice. A claim older than 30 minutes is retried.
  const claim = await exec(env.OPS, "INSERT INTO ops_owner_daily_reports(day,status,report_json,summary,written_by,sms_status,sms_reason,email_status,created_at,updated_at) VALUES(?,'building','{}','','','pending','','pending',?,?) ON CONFLICT(day) DO UPDATE SET updated_at=excluded.updated_at WHERE ops_owner_daily_reports.status='building' AND ops_owner_daily_reports.updated_at<?", [day, time, time, iso(now - 30 * MINUTE)]);
  if (claim === null) return { state: 'storage_unavailable' };
  if (!Number(claim.meta?.changes)) return { state: 'done', day };
  let report;
  try { report = await buildDailyReport(env, { day, now, fetcher }); }
  catch { await exec(env.OPS, "DELETE FROM ops_owner_daily_reports WHERE day=? AND status='building'", [day]); return { state: 'failed', day }; }
  await storeReport(env, report, now);
  await markNotesSeen(env, report.changes.map(c => c.id), now);
  const sent = await deliver(env, report, { now, fetcher, kind: 'scheduled', late: hour >= settings.hour + DAILY_LIMITS.lateHours });
  return { state: 'sent', day, ...sent };
}

/* ---------------------------------------------------------------- views */
function storedReport(row) { if (!row || row.status !== 'ready') return null; try { const report = JSON.parse(row.report_json); return object(report) && report.day ? report : null; } catch { return null; } }
export async function getDailyOverview(env, user, { now = Date.now() } = {}) {
  admin(user);
  const [settings, rows, sends] = await Promise.all([readDailySettings(env),
    optional(env.OPS, 'SELECT day,status,summary,written_by,sms_status,sms_reason,email_status,created_at,updated_at FROM ops_owner_daily_reports ORDER BY day DESC LIMIT 14'),
    optional(env.OPS, 'SELECT day,channel,kind,status,reason,created_at FROM ops_owner_daily_sends ORDER BY created_at DESC LIMIT 20')]);
  const { storageReady, ...saved } = settings, delivery = deliveryStatus(env);
  return { settings: saved, storageReady: storageReady && rows !== null, notice: rows === null ? STORAGE_MESSAGE : undefined, nextDay: reportDay(now + 24 * HOUR), coversDay: reportDay(now),
    delivery: { sms: { ready: delivery.sms.ready, secrets: delivery.sms.secrets }, email: { ready: delivery.email.ready, secrets: delivery.email.secrets }, voice: { ready: delivery.voice.ready, pinRequired: delivery.voice.pinRequired, path: delivery.voice.path, secrets: delivery.voice.secrets } },
    reports: (rows || []).filter(row => row.status === 'ready').map(row => ({ day: row.day, summary: row.summary, writtenBy: row.written_by, sms: row.sms_status, smsReason: row.sms_reason, email: row.email_status, at: row.updated_at })),
    sends: (sends || []).map(row => ({ day: row.day, channel: row.channel, kind: row.kind, status: row.status, reason: row.reason, at: row.created_at })) };
}
export async function getDailyReport(env, user, { day } = {}) {
  admin(user); dayRange(day);
  const row = await optionalOne(env.OPS, 'SELECT * FROM ops_owner_daily_reports WHERE day=?', [day]);
  const report = storedReport(row); if (!report) issue('There is no report for that day yet.', 404, 'OWNER_DAILY_NOT_FOUND');
  return { report, text: dailyFullText(report), sms: dailySmsText(report) };
}
/** A fresh look at yesterday, built now. Not stored and not sent; the AI is not used so it costs nothing. */
export async function getDailyPreview(env, user, { now = Date.now(), fetcher = globalThis.fetch } = {}) {
  admin(user);
  const report = await buildDailyReport(env, { now, fetcher, ai: false });
  return { report, text: dailyFullText(report), sms: dailySmsText(report), notice: 'Preview built just now without the AI. Counts and totals only; no customer details.' };
}
/** "Send now": rebuilds yesterday's report and texts and emails it. At most 3 a day. */
export async function sendDailyNow(env, user, input, { verifySession, now = Date.now(), fetcher = globalThis.fetch } = {}) {
  admin(user); fields(input, []);
  if (typeof verifySession !== 'function') issue('Your current sign-in must be verified first.', 401, 'OWNER_DAILY_SESSION_CHANGED');
  const current = await verifySession(); if (!current || current.id !== user.id || current.role !== user.role) issue('Your account or role changed. Reload first.', 403, 'OWNER_DAILY_SESSION_CHANGED');
  const recent = await optionalOne(env.OPS, "SELECT COUNT(DISTINCT created_at) AS n FROM ops_owner_daily_sends WHERE kind='manual' AND created_at>?", [iso(now - 24 * HOUR)]);
  if (recent === null) issue(STORAGE_MESSAGE, 503, 'OWNER_DAILY_STORAGE');
  if (count(recent.n) >= DAILY_LIMITS.manualSendsPerDay) issue(`You can send the report yourself ${DAILY_LIMITS.manualSendsPerDay} times a day. Try again tomorrow.`, 429, 'OWNER_DAILY_LIMIT');
  const report = await buildDailyReport(env, { now, fetcher, notes: 'all' });
  if (await storeReport(env, report, now) === null) issue(STORAGE_MESSAGE, 503, 'OWNER_DAILY_STORAGE');
  const sent = await deliver(env, report, { now, fetcher, kind: 'manual', actorId: user.id });
  return { ok: true, day: report.day, ...sent };
}

/* ---------------------------------------------------------------- phone report */
/** What Admin Popat says on the phone: today so far, yesterday's summary and what needs the owner. */
export function spokenBriefing({ today, yesterday, now = Date.now() }) {
  const a = today.activity || {}, inv = today.money?.invoices, w = today.money?.website, t = today.team, c = today.calls;
  const s = [`Here is your AUAPW report as of ${clock(now)} India time.`];
  s.push(`Today so far: ${plural(a.newLeads ?? 0, 'new lead')} and ${plural(a.newOrders ?? 0, 'new order')}${t && t.won !== null ? `, ${t.won} won and ${t.lost} lost` : ''}.`);
  const money = [w && w.dayRevenueCents !== null ? `${dollars(w.dayRevenueCents)} in website sales` : null, inv?.paidCents ? `${dollars(inv.paidCents)} in invoice payments` : null].filter(Boolean);
  s.push(money.length ? `Money in today: ${money.join(' and ')}.` : 'No money recorded yet today.');
  if (inv?.outstandingCents) s.push(`Customers still owe ${dollars(inv.outstandingCents)}${inv.overdueCount ? `, with ${plural(inv.overdueCount, 'invoice')} overdue` : ''}.`);
  if (w?.monthRevenueCents !== null && w?.monthRevenueCents !== undefined) s.push(`This month so far: ${dollars(w.monthRevenueCents)} in website sales.`);
  if (a.staff) s.push(`${plural(a.staff.online ?? 0, 'person is', 'people are')} online in the CRM now.`);
  if (c?.available) s.push(`${plural(c.total.calls, 'call')} today, ${c.total.missed} missed.`);
  s.push(today.problems.length ? `Things that need you: ${today.problems.slice(0, 4).join(' ')}` : 'Nothing urgent needs you right now.');
  if (yesterday?.summary) s.push(`Yesterday: ${yesterday.summary}`);
  if (yesterday?.changes?.length) s.push(`CRM changes: ${yesterday.changes.map(x => x.text.split(':')[0]).join('; ')}.`);
  if (today.setup?.length) s.push(`Setup: ${today.setup[0]}`);
  return s.join(' ').slice(0, DAILY_LIMITS.spokenChars);
}
async function sameSecret(a, b) {
  const enc = new TextEncoder(), [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(String(a))), crypto.subtle.digest('SHA-256', enc.encode(String(b)))]);
  const p = new Uint8Array(x), q = new Uint8Array(y); let diff = 0; for (let i = 0; i < p.length; i++) diff |= p[i] ^ q[i]; return diff === 0;
}
async function logVoice(env, outcome, reason, now) { await exec(env.OPS, 'INSERT INTO ops_owner_voice_requests(id,outcome,reason,created_at) VALUES(?,?,?,?)', [crypto.randomUUID(), outcome, reason, iso(now)]); }
function voiceJson(value, status = 200) { return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' } }); }
/** GET /voice/owner-briefing?phone=<caller>&pin=<optional>, called by JustCall's AI Voice Agent.
 * Needs the shared secret in "Authorization: Bearer <OWNER_VOICE_TOKEN>" or "x-auapw-voice-token".
 * Answers 200 with { ok, briefing } so the agent can read out either the report or the refusal. */
export async function ownerVoiceBriefing(request, env, { now = Date.now(), fetcher = globalThis.fetch } = {}) {
  if (request.method !== 'GET') return voiceJson({ ok: false, error: 'Use GET.' }, 405);
  const token = secret(env, 'OWNER_VOICE_TOKEN'), owner = normalizePhone(secret(env, 'OWNER_PHONE'));
  if (!token || token.length < 32 || !owner) return voiceJson({ ok: false, briefing: 'Phone reports are not set up yet.' }, 503);
  const given = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '') || request.headers.get('x-auapw-voice-token') || '';
  if (!given || !(await sameSecret(given, token))) { await logVoice(env, 'refused', 'token', now); return voiceJson({ ok: false, error: 'Not allowed.' }, 401); }
  const [hourRefused, dayRefused, dayAnswered] = await Promise.all([
    optionalOne(env.OPS, "SELECT COUNT(*) AS n FROM ops_owner_voice_requests WHERE outcome='refused' AND created_at>?", [iso(now - HOUR)]),
    optionalOne(env.OPS, "SELECT COUNT(*) AS n FROM ops_owner_voice_requests WHERE outcome='refused' AND created_at>?", [iso(now - 24 * HOUR)]),
    optionalOne(env.OPS, "SELECT COUNT(*) AS n FROM ops_owner_voice_requests WHERE outcome='answered' AND created_at>?", [iso(now - 24 * HOUR)]),
  ]);
  if (hourRefused === null) return voiceJson({ ok: false, briefing: 'The report is not available right now. Please check the CRM.' }, 503);
  if (count(hourRefused.n) >= DAILY_LIMITS.voiceRefusalsPerHour || count(dayRefused.n) >= DAILY_LIMITS.voiceRefusalsPerDay || count(dayAnswered.n) >= DAILY_LIMITS.voicePerDay) { await logVoice(env, 'limited', 'limit', now); return voiceJson({ ok: false, briefing: 'Phone reports are paused for now. Please check the CRM.' }); }
  const url = new URL(request.url), caller = normalizePhone(url.searchParams.get('phone'));
  if (!caller || caller !== owner) { await logVoice(env, 'refused', 'caller', now); return voiceJson({ ok: false, briefing: 'Sorry, this line gives reports only to the owner.' }); }
  const pin = secret(env, 'OWNER_VOICE_PIN');
  if (pin && /^\d{4,8}$/.test(pin)) {
    const said = String(url.searchParams.get('pin') || '').replace(/\D/g, '');
    if (!said) return voiceJson({ ok: false, needPin: true, briefing: 'Please say your PIN.' });
    if (!(await sameSecret(said, pin))) { await logVoice(env, 'refused', 'pin', now); return voiceJson({ ok: false, needPin: true, briefing: 'That PIN is not right.' }); }
  }
  const todayDay = businessDay(now), { start } = dayRange(todayDay), until = iso(now);
  const [activity, money, team, calls, setup, stored] = await Promise.all([
    buildOwnerReport(env, { since: start, until, now }).catch(() => null),
    moneyFor(env, { day: todayDay, start, end: until, now }).catch(() => null),
    teamFor(env, { day: todayDay, start, end: until }).catch(() => null),
    callsFor(env, { start, end: until, fetcher }),
    setupFor(env, now).catch(() => []),
    optionalOne(env.OPS, 'SELECT * FROM ops_owner_daily_reports WHERE day=?', [reportDay(now)]),
  ]);
  const today = { activity, money, team, calls, setup }; today.problems = problemsFrom(today);
  const briefing = spokenBriefing({ today, yesterday: storedReport(stored), now });
  await logVoice(env, 'answered', '', now);
  return voiceJson({ ok: true, briefing, asOf: until });
}

/* ---------------------------------------------------------------- API */
export async function handleOwnerDailyApi(request, env, user, url, { json, body, headers, verifySession }) {
  const path = url.pathname; if (!path.startsWith('/api/owner/daily')) return null;
  const send = (data, status = 200) => json(data, status, headers);
  try {
    if (request.method === 'GET') {
      if (path === '/api/owner/daily') return send(await getDailyOverview(env, user));
      if (path === '/api/owner/daily/report') return send(await getDailyReport(env, user, { day: url.searchParams.get('day') || '' }));
      if (path === '/api/owner/daily/preview') return send(await getDailyPreview(env, user));
      return send({ error: 'Not found.' }, 404);
    }
    if (request.method !== 'POST') return send({ error: 'Use the owner report controls.' }, 405);
    if (!['/api/owner/daily/settings', '/api/owner/daily/send-now'].includes(path)) return send({ error: 'Not found.' }, 404);
    admin(user);
    if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return send({ error: 'Send a JSON request.' }, 415);
    const input = await body(request, 1024);
    if (path === '/api/owner/daily/settings') return send(await saveDailySettings(env, user, input, { verifySession }));
    return send(await sendDailyNow(env, user, input, { verifySession }));
  } catch (error) {
    if (error?.ownerDaily) return send({ error: error.message, code: error.code }, Number(error.status) || 400);
    throw error;
  }
}
