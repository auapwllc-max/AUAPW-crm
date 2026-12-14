// Support team review queue.
//
// Google Business Profile, Trustpilot and BBB each email info@auapw.com when a customer leaves a
// review. None of them offers AUAPW an API it can use today for replies (Google needs approved
// Business Profile API access, Trustpilot needs its paid API module, BBB has no reply API), so
// the queue is fed from those notification emails: an admin turns on intake using the Gmail
// account they connected in Calls & email (it must be the mailbox that receives the review
// emails). Every scheduled run reads new review emails (read only), adds each review once and
// assigns it to an available Support team member, longest-waiting first.
//
// Only the Support department handles reviews. Managers and admins can see the queue, reassign
// and close items. Agents write the reply here (optionally starting from an AI draft made by the
// built-in Workers AI), post it themselves on the review site, then mark it replied.
// Nothing in this module posts to a review site or emails a customer.
import { rank, eventStatement } from './data.js';
import { gmailAccessFor, gmailRequest, messageText } from './comms.js';
import { AI_MODEL } from './ai.js';

export const PROVIDERS = Object.freeze({
 google: { label: 'Google', site: 'https://business.google.com/reviews' },
 trustpilot: { label: 'Trustpilot', site: 'https://businessapp.b2b.trustpilot.com/reviews' },
 bbb: { label: 'BBB', site: 'https://www.bbb.org/account/login' },
});
const STATUSES = ['new', 'assigned', 'replied', 'closed'];
const OPEN = ['new', 'assigned'];
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const HANDLER_ROLES = ['sales', 'staff'];
const MAX_TEXT = 4000;
const FIRST_LOOKBACK_DAYS = 30;
const MAX_PAGES = 4;
const SUGGESTIONS_PER_DAY = 100;
const QUERY = '{from:businessprofile-noreply@google.com from:noreply.notifications@trustpilot.com from:bbb.org} {subject:"left a review" subject:"star review" subject:"Customer Review"}';

function issue(message, status = 400, code = 'SUPPORT_REVIEWS_INVALID_REQUEST') { const e = new Error(message); e.status = status; e.code = code; e.supportReviews = true; throw e; }
function iso() { return new Date().toISOString(); }
function storage() { issue('The reviews queue is not set up yet. Apply support-reviews-schema.sql to the operations database.', 503, 'SUPPORT_REVIEWS_STORAGE_UNAVAILABLE'); }
async function all(db, sql, params = []) { if (typeof db?.prepare !== 'function') storage(); try { return (await db.prepare(sql).bind(...params).all()).results || []; } catch (error) { if (error?.supportReviews) throw error; storage(); } }
async function first(db, sql, params = []) { return (await all(db, sql, params))[0] || null; }
async function batch(db, statements) { try { return await db.batch(statements); } catch { storage(); } }
function actor(user) { if (!user || typeof user.id !== 'string' || !user.id) issue('Sign in to use the reviews queue.', 401, 'SUPPORT_REVIEWS_UNAUTHORIZED'); if (rank(user) < 1) issue('Your account cannot use the reviews queue.', 403, 'SUPPORT_REVIEWS_FORBIDDEN'); }
function clean(value, max) { return String(value ?? '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max); }
function text(value, max, label, min = 0) { if (typeof value !== 'string') issue(`Enter the ${label}.`); const out = clean(value, max + 1); if (out.length < min || out.length > max) issue(`The ${label} must be ${min ? min + ' to ' : 'at most '}${max} characters.`); return out; }
function fields(input, allowed) { if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !allowed.includes(key))) issue('This request contains unsupported fields.'); }

/** Support membership, read from the department settings (collaboration-schema.sql). */
async function isSupportMember(env, userId) {
 try { return !!(await env.OPS.prepare("SELECT 1 AS m FROM ops_department_members WHERE user_id=? AND department='support'").bind(userId).first()); } catch { return false; }
}
async function access(env, user) {
 actor(user);
 const member = await isSupportMember(env, user.id);
 return { member, handler: member && HANDLER_ROLES.includes(user.role), manage: rank(user) >= 3, admin: user.role === 'admin', read: member || rank(user) >= 3 };
}

/** What the signed-in person may do in the queue: { canRead, canHandle, canManage, canSetUpIntake }. */
export async function supportReviewsMeta(env, user) {
 const none = { canRead: false, canHandle: false, canManage: false, canSetUpIntake: false };
 try { const a = await access(env, user); return { canRead: a.read, canHandle: a.handler, canManage: a.manage, canSetUpIntake: a.admin }; } catch { return none; }
}

/* ---------- parsing review notification emails ---------- */
function header(payload, name) { return String((payload?.headers || []).find(h => String(h.name).toLowerCase() === name.toLowerCase())?.value || '').slice(0, 2000); }
function senderAddress(value) { const found = String(value).match(/<([^<>@\s]+@[^<>\s]+)>/) || String(value).match(/([^\s<>"]+@[^\s<>"]+)/); return found ? found[1].toLowerCase() : ''; }
/** Which provider sent this, checked on the sender address (not the display name) and Gmail's sender checks. */
/** True when Gmail's Authentication-Results show the sender's own domain passed: DMARC pass for that
 * From domain, or a DKIM pass signed by that domain or a parent of it. A DKIM pass signed by some
 * other domain (anyone can sign their own mail) does not count. */
export function senderAligned(address, authResults = '') {
 const domain = String(address).split('@')[1] || '';
 if (!domain) return false;
 const within = d => { d = String(d || '').toLowerCase().replace(/^@/, ''); return !!d && (domain === d || domain.endsWith('.' + d)); };
 const results = String(authResults).toLowerCase().split(/;\s*/);
 return results.some(r => (/^\s*dmarc=pass\b/.test(r) && within(r.match(/header\.from=([a-z0-9.-]+)/)?.[1])) ||
  (/^\s*dkim=pass\b/.test(r) && within(r.match(/header\.(?:d|i)=@?([a-z0-9.-]+)/)?.[1])));
}
/** The review site that sent an email ('google', 'trustpilot' or 'bbb'), or null. Checked on the sender
 * address itself (never the display name) and on Gmail's sender checks for that address's domain. */
export function providerFor(from, authResults = '') {
 const address = senderAddress(from);
 let provider = null;
 if (address === 'businessprofile-noreply@google.com') provider = 'google';
 else if (address === 'noreply.notifications@trustpilot.com') provider = 'trustpilot';
 else if (/^customerreviews@([a-z0-9-]+\.)?bbb\.org$/.test(address)) provider = 'bbb';
 return provider && senderAligned(address, authResults) ? provider : null;
}
function lines(value) { return String(value).replace(/\r\n/g, '\n').split('\n').map(line => line.trim()); }
function stripUrls(value) { return String(value).replace(/<https?:\/\/[^>\s]*>/g, ' ').replace(/\[https?:\/\/[^\]\s]*\]/g, ' ').replace(/https?:\/\/\S+/g, ' '); }

/** A Google Business Profile review email to { provider, reviewer, stars, body, replyUrl, providerReviewId }, or null. */
export function parseGoogle(subject, body) {
 if (!/left a review for/i.test(subject)) return null;
 const starMatch = body.match(/new\s+([1-5])-star review/i);
 const reviewer = clean(subject.replace(/\s+left a review for[\s\S]*$/i, ''), 200);
 const link = body.match(/https:\/\/business\.google\.com\/n\/(\d{1,30})\/reviews\/([A-Za-z0-9_-]{10,300})(?:\?[^\s>\]]*)?/);
 let reviewText = '';
 const start = body.search(/Read review/i), end = body.search(/Reply to review/i);
 if (start >= 0 && end > start) {
  const kept = lines(stripUrls(body.slice(start + 'Read review'.length, end))).filter(Boolean);
  reviewText = kept.slice(1).join('\n'); // the first line is the business name
  if (/only left a rating/i.test(reviewText)) reviewText = '';
 }
 let replyUrl = '';
 if (link) { const fid = link[0].match(/[?&]fid=(\d{1,30})/); replyUrl = `https://business.google.com/n/${link[1]}/reviews/${link[2]}${fid ? '?fid=' + fid[1] : ''}`; }
 return { provider: 'google', reviewer, stars: starMatch ? Number(starMatch[1]) : null, body: clean(reviewText, MAX_TEXT), replyUrl, providerReviewId: link ? link[2] : '' };
}
/** A Trustpilot new-review email to { provider, reviewer, stars, body, replyUrl, providerReviewId }, or null. */
export function parseTrustpilot(subject, body) {
 const intro = body.match(/^\s*(.+?) just left a new ([1-5])-star review[^\n]*/m);
 if (!intro && !/new [1-5]-star review/i.test(subject)) return null;
 const id = body.match(/https:\/\/businessapp\.b2b\.trustpilot\.com\/reviews\/([a-f0-9]{24})/i) || body.match(/https:\/\/www\.trustpilot\.com\/reviews\/([a-f0-9]{24})/i);
 let reviewText = '';
 if (intro) {
  const after = body.slice(body.indexOf(intro[0]) + intro[0].length), stop = after.search(/See this review/i);
  reviewText = lines(stripUrls(stop >= 0 ? after.slice(0, stop) : after)).filter(Boolean).join('\n').replace(/^[:\s]+/, '').replace(/[⭐★️]/g, '').trim();
 }
 const stars = intro ? Number(intro[2]) : Number(subject.match(/new ([1-5])-star/i)?.[1]) || null;
 return { provider: 'trustpilot', reviewer: clean(intro?.[1] || '', 200), stars, body: clean(reviewText, MAX_TEXT), replyUrl: id ? `https://businessapp.b2b.trustpilot.com/reviews/${id[1].toLowerCase()}` : PROVIDERS.trustpilot.site, providerReviewId: id ? id[1].toLowerCase() : '' };
}
/** A BBB customer-review email to { provider, reviewer, stars: null, body: '', replyUrl, providerReviewId }, or null. */
export function parseBbb(subject, body) {
 if (!/customer review/i.test(subject)) return null;
 const id = body.match(/Review ID:\s*\**\s*(\d{1,20})/i), customer = body.match(/Customer:\s*\**\s*([^\n*]{1,200})/i);
 if (!id) return null;
 return { provider: 'bbb', reviewer: clean(customer?.[1] || '', 200), stars: null, body: '', replyUrl: PROVIDERS.bbb.site, providerReviewId: id[1] };
}
/** A Gmail message (format=full) to a review, or null when it is not a review notification. */
export function parseReviewEmail(message) {
 const payload = message?.payload; if (!payload) return null;
 const provider = providerFor(header(payload, 'From'), header(payload, 'Authentication-Results'));
 if (!provider) return null;
 const subject = header(payload, 'Subject'), body = messageText(payload);
 const parsed = provider === 'google' ? parseGoogle(subject, body) : provider === 'trustpilot' ? parseTrustpilot(subject, body) : parseBbb(subject, body);
 if (!parsed) return null;
 const at = Number(message.internalDate);
 return { ...parsed, receivedAt: Number.isFinite(at) && at > 0 ? new Date(at).toISOString() : iso() };
}

/* ---------- intake from the connected mailbox ---------- */
/** Reads new review emails from the chosen mailbox and adds each review once.
 * Returns { ok, added, skipped, failed, complete } or { ok, skipped: 'intake_off' }. */
export async function runSupportReviewIntake(env, { now = Date.now() } = {}) {
 const setup = await first(env.OPS, 'SELECT * FROM ops_support_review_intake WHERE id=1');
 if (!setup || setup.enabled !== 1 || !setup.mailbox_user_id) return { ok: true, skipped: 'intake_off', added: 0 };
 const started = new Date(now).toISOString();
 const record = (state, message, through = setup.checked_through) => env.OPS.prepare('UPDATE ops_support_review_intake SET last_checked_at=?,last_state=?,last_message=?,checked_through=? WHERE id=1 AND revision=?').bind(started, state, String(message).slice(0, 300), through, setup.revision).run();
 let token;
 try { ({ token } = await gmailAccessFor(env, { id: setup.mailbox_user_id })); }
 catch (error) { await record('mailbox_error', error?.message || 'The connected Gmail could not be opened.'); return { ok: false, added: 0, error: error?.code || 'MAILBOX_ERROR' }; }
 // Look back one hour past the last complete check so a late-delivered email is not missed.
 const since = setup.checked_through ? Date.parse(setup.checked_through) - 3600000 : now - FIRST_LOOKBACK_DAYS * 86400000;
 const query = `${QUERY} after:${Math.floor(since / 1000)}`;
 const ids = []; let pageToken = '', complete = true;
 try {
  for (let page = 0; page < MAX_PAGES; page++) {
   const list = await gmailRequest(token, `/messages?maxResults=25&q=${encodeURIComponent(query)}${pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''}`);
   for (const m of list.messages || []) if (typeof m?.id === 'string' && /^[A-Za-z0-9]{6,40}$/.test(m.id)) ids.push(m.id);
   pageToken = typeof list.nextPageToken === 'string' ? list.nextPageToken : '';
   if (!pageToken) break;
   if (page === MAX_PAGES - 1) complete = false;
  }
 } catch (error) { await record('mailbox_error', error?.message || 'Gmail could not be read.'); return { ok: false, added: 0, error: error?.code || 'MAILBOX_ERROR' }; }
 const known = new Set(ids.length ? (await all(env.OPS, "SELECT source_key FROM ops_support_reviews WHERE source='email' AND source_key IN (SELECT value FROM json_each(?))", [JSON.stringify(ids)])).map(r => r.source_key) : []);
 let added = 0, skipped = 0, failed = 0;
 for (const id of ids) {
  if (known.has(id)) continue;
  let review;
  try { review = parseReviewEmail(await gmailRequest(token, `/messages/${id}?format=full`)); } catch { failed++; continue; }
  if (!review) { skipped++; continue; }
  const result = await env.OPS.prepare(`INSERT INTO ops_support_reviews(id,provider,source,source_key,provider_review_id,reviewer,stars,body,reply_url,received_at,status,created_by,created_at,updated_at)
   SELECT ?,?,'email',?,?,?,?,?,?,?,'new','review-intake',?,? WHERE NOT EXISTS(SELECT 1 FROM ops_support_reviews WHERE provider=? AND provider_review_id<>'' AND provider_review_id=?)
   ON CONFLICT(provider,source,source_key) DO NOTHING`).bind(crypto.randomUUID(), review.provider, id, review.providerReviewId, review.reviewer, review.stars, review.body, review.replyUrl, review.receivedAt, started, started, review.provider, review.providerReviewId).run();
  added += Number(result?.meta?.changes || 0);
 }
 // Move the window forward only when every page was read and nothing failed, so nothing is skipped.
 const through = complete && !failed ? started : setup.checked_through;
 await record(failed ? 'partial' : 'ok', `${added} new review${added === 1 ? '' : 's'} added${skipped ? `; ${skipped} email${skipped === 1 ? '' : 's'} skipped (not a review, or the sender could not be verified)` : ''}${failed ? `; ${failed} email${failed === 1 ? '' : 's'} could not be read and will be tried again` : ''}.`, through);
 return { ok: true, added, skipped, failed, complete };
}

/* ---------- assignment to available Support members ---------- */
async function availableSupport(env, time) {
 let people;
 try {
  people = (await env.OPS.prepare(`SELECT m.user_id,a.user_role,t.last_assigned_at,
    (SELECT max_open FROM ops_assignment_limits l WHERE l.user_id=m.user_id) AS max_open,
    (SELECT count(*) FROM ops_support_reviews r WHERE r.assigned_to=m.user_id AND r.status='assigned') AS open_reviews
   FROM ops_department_members m
   JOIN ops_work_availability a ON a.user_id=m.user_id AND a.available=1 AND a.lease_expires_at>? AND a.user_role IN ('sales','staff')
   JOIN ops_staff_presence p ON p.user_id=m.user_id AND p.lease_expires_at>?
   LEFT JOIN ops_support_review_turns t ON t.user_id=m.user_id
   WHERE m.department='support' ORDER BY COALESCE(t.last_assigned_at,''),m.user_id LIMIT 50`).bind(time, time).all()).results || [];
 } catch {
  // Without the work-limits table, nobody has a limit.
  try { people = (await env.OPS.prepare(`SELECT m.user_id,a.user_role,t.last_assigned_at,NULL AS max_open,0 AS open_reviews FROM ops_department_members m JOIN ops_work_availability a ON a.user_id=m.user_id AND a.available=1 AND a.lease_expires_at>? AND a.user_role IN ('sales','staff') JOIN ops_staff_presence p ON p.user_id=m.user_id AND p.lease_expires_at>? LEFT JOIN ops_support_review_turns t ON t.user_id=m.user_id WHERE m.department='support' ORDER BY COALESCE(t.last_assigned_at,''),m.user_id LIMIT 50`).bind(time, time).all()).results || []; } catch { return []; }
 }
 return people.filter(p => p.max_open == null || Number(p.open_reviews) < Number(p.max_open));
}
async function activePerson(env, id) {
 try { const p = await env.READ.prepare('SELECT id,name,role,is_active,must_change_password FROM users WHERE id=?').bind(id).first(); return p && HANDLER_ROLES.includes(p.role) && Number(p.is_active) === 1 && Number(p.must_change_password || 0) !== 1 ? p : null; } catch { return null; }
}
/** Assigns up to `limit` waiting reviews to available Support members. Returns { ok, assigned, reason? }. */
export async function assignSupportReviews(env, { limit = 5 } = {}) {
 limit = Math.max(1, Math.min(10, Math.floor(Number(limit)) || 5)); let assigned = 0;
 for (let i = 0; i < limit; i++) {
  const time = iso();
  const review = await first(env.OPS, "SELECT id,revision FROM ops_support_reviews WHERE status='new' AND assigned_to='' ORDER BY received_at,id LIMIT 1");
  if (!review) break;
  let person = null;
  for (const candidate of await availableSupport(env, time)) { const p = await activePerson(env, candidate.user_id); if (p && p.role === candidate.user_role) { person = p; break; } }
  if (!person) return { ok: true, assigned, reason: 'no_available_support' };
  const name = String(person.name || 'Support team member').slice(0, 200);
  const results = await batch(env.OPS, [
   env.OPS.prepare("UPDATE ops_support_reviews SET status='assigned',assigned_to=?,assigned_name=?,assigned_at=?,revision=revision+1,updated_at=? WHERE id=? AND revision=? AND status='new' AND assigned_to=''").bind(person.id, name, time, time, review.id, review.revision),
   env.OPS.prepare('INSERT INTO ops_support_review_turns(user_id,last_assigned_at) SELECT ?,? WHERE changes()=1 ON CONFLICT(user_id) DO UPDATE SET last_assigned_at=excluded.last_assigned_at').bind(person.id, time),
   env.OPS.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) SELECT ?,'review-routing','Review routing','system','support_review_assigned','support_reviews',?,'assigned',?,? WHERE EXISTS(SELECT 1 FROM ops_support_reviews WHERE id=? AND assigned_to=? AND assigned_at=?)").bind('support-review-assign:' + crypto.randomUUID(), review.id, JSON.stringify({ assignedTo: person.id, assignedName: name }), time, review.id, person.id, time),
  ]);
  assigned += Number(results?.[0]?.meta?.changes || 0);
 }
 return { ok: true, assigned };
}

/** Scheduled step: read new review emails, then assign waiting reviews. Returns { intake, routing }; never throws. */
export async function scheduledSupportReviews(env) {
 let intake = null, routing = null;
 try { intake = await runSupportReviewIntake(env); } catch { console.error(JSON.stringify({ event: 'support_review_intake_unavailable' })); }
 try { routing = await assignSupportReviews(env, { limit: 5 }); } catch { console.error(JSON.stringify({ event: 'support_review_routing_unavailable' })); }
 return { intake, routing };
}

/* ---------- reading the queue ---------- */
function view(row) {
 return { id: row.id, provider: row.provider, providerLabel: PROVIDERS[row.provider]?.label || row.provider, source: row.source, reviewer: row.reviewer, stars: row.stars, body: row.body, replyUrl: row.reply_url || PROVIDERS[row.provider]?.site || '', receivedAt: row.received_at, status: row.status, assignedTo: row.assigned_to, assignedName: row.assigned_name, assignedAt: row.assigned_at, draft: row.draft, reply: row.reply, doneName: row.done_name, doneAt: row.done_at, revision: row.revision };
}
/** The queue for the signed-in person: rows for the chosen tab and site, counts, and for managers the
 * Support members, and for admins the review-email setting. */
export async function listSupportReviews(env, user, params = new URLSearchParams()) {
 const a = await access(env, user);
 if (!a.read) issue('Only the Support team can open the reviews queue.', 403, 'SUPPORT_REVIEWS_FORBIDDEN');
 const tab = ['mine', 'waiting', 'done', 'all'].includes(params.get('tab')) ? params.get('tab') : a.handler ? 'mine' : 'waiting';
 const where = [], args = [];
 if (tab === 'mine') { where.push("assigned_to=? AND status='assigned'"); args.push(user.id); }
 else if (tab === 'waiting') where.push("status IN ('new','assigned')");
 else if (tab === 'done') where.push("status IN ('replied','closed')");
 // Agents see their own reviews and unassigned ones; managers and admins see the whole queue.
 if (!a.manage) { where.push("(assigned_to=? OR assigned_to='')"); args.push(user.id); }
 const provider = Object.hasOwn(PROVIDERS, params.get('provider') || '') ? params.get('provider') : '';
 if (provider) { where.push('provider=?'); args.push(provider); }
 const order = tab === 'done' ? 'COALESCE(done_at,updated_at) DESC' : 'received_at ASC';
 const rows = await all(env.OPS, `SELECT * FROM ops_support_reviews ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order},id LIMIT 200`, args);
 const counts = await first(env.OPS, `SELECT sum(status='new') AS waiting,sum(status='assigned') AS assigned,sum(status='assigned' AND assigned_to=?) AS mine,sum(status IN ('replied','closed') AND julianday(done_at)>=julianday('now','-7 days')) AS done_week FROM ops_support_reviews`, [user.id]);
 const result = { ok: true, tab, provider, rows: rows.map(view), counts: { waiting: Number(counts?.waiting || 0), assigned: Number(counts?.assigned || 0), mine: Number(counts?.mine || 0), doneThisWeek: Number(counts?.done_week || 0) }, canHandle: a.handler, canManage: a.manage, canSetUpIntake: a.admin, providers: Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [k, v.label])) };
 if (a.manage) {
  const members = await all(env.OPS, "SELECT m.user_id,a.available,a.lease_expires_at FROM ops_department_members m LEFT JOIN ops_work_availability a ON a.user_id=m.user_id WHERE m.department='support' ORDER BY m.user_id LIMIT 200");
  let names = [];
  try { names = (await env.READ.prepare('SELECT id,name,role,is_active FROM users WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(members.map(m => m.user_id))).all()).results || []; } catch { names = []; }
  const byId = new Map(names.map(n => [n.id, n])), time = iso();
  result.members = members.map(m => ({ m, p: byId.get(m.user_id) })).filter(({ p }) => p && Number(p.is_active) === 1 && HANDLER_ROLES.includes(p.role)).map(({ m, p }) => ({ id: p.id, name: String(p.name || 'Support team member').slice(0, 200), available: m.available === 1 && !!m.lease_expires_at && m.lease_expires_at > time }));
 }
 if (a.admin) {
  const setup = await first(env.OPS, 'SELECT enabled,mailbox_user_id,mailbox_email,checked_through,last_checked_at,last_state,last_message,revision FROM ops_support_review_intake WHERE id=1');
  let connected = null;
  try { connected = await env.OPS.prepare('SELECT email FROM ops_gmail_accounts WHERE user_id=?').bind(user.id).first(); } catch { connected = null; }
  result.intake = { enabled: setup?.enabled === 1, mailboxEmail: setup?.mailbox_email || '', mailboxIsYours: setup?.mailbox_user_id === user.id, checkedThrough: setup?.checked_through || null, lastCheckedAt: setup?.last_checked_at || null, lastState: setup?.last_state || '', lastMessage: setup?.last_message || '', revision: Number(setup?.revision || 0), yourGmail: connected?.email || '' };
 }
 return result;
}

/* ---------- changes ---------- */
async function loadReview(env, id) { if (typeof id !== 'string' || !UUID.test(id)) issue('Choose a review from the queue.'); const row = await first(env.OPS, 'SELECT * FROM ops_support_reviews WHERE id=?', [id]); if (!row) issue('That review is no longer in the queue.', 404, 'SUPPORT_REVIEW_NOT_FOUND'); return row; }
function expected(row, input) { if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision !== row.revision) issue('This review changed since you opened it. Reload the queue and try again.', 409, 'SUPPORT_REVIEW_CHANGED'); }
function canWork(a, user, row) { return a.manage || (a.handler && row.assigned_to === user.id); }
function safeReplyUrl(provider, value) {
 if (value === undefined || value === null || value === '') return PROVIDERS[provider].site;
 let url; try { url = new URL(String(value)); } catch { issue('Use the review’s link on the review site.'); }
 const hosts = { google: ['business.google.com', 'www.google.com', 'maps.google.com', 'g.page'], trustpilot: ['businessapp.b2b.trustpilot.com', 'www.trustpilot.com'], bbb: ['www.bbb.org'] }[provider];
 if (url.protocol !== 'https:' || url.username || url.password || url.port || !hosts.includes(url.hostname) || String(value).length > 1000) issue('Use a link on the review site itself (Google, Trustpilot or BBB).');
 return url.href;
}
async function update(env, user, row, setSql, setArgs, action, outcome, detail = '') {
 const time = iso(), ev = eventStatement(env, user, action, 'support_reviews', row.id, outcome, detail);
 const results = await batch(env.OPS, [env.OPS.prepare(`UPDATE ops_support_reviews SET ${setSql},revision=revision+1,updated_at=? WHERE id=? AND revision=?`).bind(...setArgs, time, row.id, row.revision), ev.statement]);
 if (Number(results?.[0]?.meta?.changes || 0) !== 1) issue('This review changed since you opened it. Reload the queue and try again.', 409, 'SUPPORT_REVIEW_CHANGED');
 return view(await first(env.OPS, 'SELECT * FROM ops_support_reviews WHERE id=?', [row.id]));
}
async function suggestReply(env, row) {
 const fallback = row.stars && row.stars >= 4
  ? `Thank you${row.reviewer ? ', ' + row.reviewer.split(/\s+/)[0] : ''}, for taking the time to share your experience with AUAPW. We're glad we could help, and we look forward to helping you again.`
  : `Thank you for your feedback${row.reviewer ? ', ' + row.reviewer.split(/\s+/)[0] : ''}. We're sorry your experience didn't meet expectations. We'd like to look into this and make it right, so please contact our support team with your order details and we'll follow up with you directly.`;
 if (!env.AI || typeof env.AI.run !== 'function') return { draft: fallback, source: 'template' };
 const system = 'You write short public replies to customer reviews for AUAPW LLC, a US seller of used and remanufactured engines and transmissions. Write one reply of 2 to 4 sentences in a warm, professional tone. Thank the reviewer. For a negative or unclear review, apologise for their experience without admitting fault or fraud, and invite them to contact the support team so it can be resolved privately. Never mention prices, refunds, order numbers, phone numbers, email addresses, links or legal matters, and never argue. If the review has no text, keep it to one or two sentences. Reply with the text only.';
 const facts = { site: PROVIDERS[row.provider].label, stars: row.stars, reviewerFirstName: (row.reviewer || '').split(/\s+/)[0] || null, review: row.body || '(rating only, no text)' };
 try {
  const out = await Promise.race([env.AI.run(AI_MODEL, { messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(facts) }], temperature: 0.3, max_tokens: 300, stream: false }), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 15000))]);
  const draft = clean(typeof out?.response === 'string' ? out.response : '', 1500).replace(/^["']|["']$/g, '');
  // Drop anything that looks like contact details or a link, in case the model adds them.
  if (draft.length >= 20 && !/https?:\/\/|www\.|@|\+?\d[\d\s().-]{7,}\d/.test(draft)) return { draft, source: 'ai' };
 } catch { /* fall back to the template */ }
 return { draft: fallback, source: 'template' };
}

/** One change to the queue, chosen by input.intent (add, intake, check_now, suggest, save_draft,
 * mark_replied, close, reopen, take, assign). Returns the changed review or the result of the step. */
export async function mutateSupportReviews(env, user, input, { verifySession } = {}) {
 const a = await access(env, user);
 if (!a.read) issue('Only the Support team can change the reviews queue.', 403, 'SUPPORT_REVIEWS_FORBIDDEN');
 if (!input || typeof input !== 'object' || Array.isArray(input)) issue('Send the review change.');
 if (typeof verifySession === 'function') { const current = await verifySession(); if (current?.id !== user.id || current?.role !== user.role) issue('Your sign-in changed. Reload the page.', 401, 'SUPPORT_REVIEWS_SESSION_CHANGED'); }
 const intent = input.intent;
 if (intent === 'add') {
  fields(input, ['intent', 'requestId', 'provider', 'reviewer', 'stars', 'body', 'replyUrl']);
  if (!a.handler && !a.manage) issue('Only Support team members and managers can add a review.', 403, 'SUPPORT_REVIEWS_FORBIDDEN');
  if (typeof input.requestId !== 'string' || !UUID.test(input.requestId)) issue('Refresh the page and try again.');
  if (!Object.hasOwn(PROVIDERS, input.provider)) issue('Choose Google, Trustpilot or BBB.');
  const stars = input.stars === null || input.stars === undefined || input.stars === '' ? null : Number(input.stars);
  if (stars !== null && !(Number.isInteger(stars) && stars >= 1 && stars <= 5)) issue('Stars must be 1 to 5, or left empty.');
  const reviewer = text(input.reviewer ?? '', 200, 'reviewer name'), body = text(input.body ?? '', MAX_TEXT, 'review text'), replyUrl = safeReplyUrl(input.provider, input.replyUrl);
  const time = iso(), id = crypto.randomUUID(), ev = eventStatement(env, user, 'support_review_added', 'support_reviews', id, 'added', JSON.stringify({ provider: input.provider }));
  await batch(env.OPS, [env.OPS.prepare("INSERT INTO ops_support_reviews(id,provider,source,source_key,reviewer,stars,body,reply_url,received_at,status,created_by,created_at,updated_at) VALUES(?,?,'manual',?,?,?,?,?,?,'new',?,?,?) ON CONFLICT(provider,source,source_key) DO NOTHING").bind(id, input.provider, input.requestId.toLowerCase(), reviewer, stars, body, replyUrl, time, user.id, time, time), ev.statement]);
  const saved = await first(env.OPS, "SELECT * FROM ops_support_reviews WHERE source='manual' AND source_key=?", [input.requestId.toLowerCase()]);
  await assignSupportReviews(env, { limit: 1 }).catch(() => null);
  return { ok: true, review: view(await first(env.OPS, 'SELECT * FROM ops_support_reviews WHERE id=?', [saved.id])) };
 }
 if (intent === 'intake') {
  fields(input, ['intent', 'enabled', 'expectedRevision']);
  if (!a.admin) issue('Only an admin can choose the mailbox for review emails.', 403, 'SUPPORT_REVIEWS_FORBIDDEN');
  if (typeof input.enabled !== 'boolean') issue('Choose on or off.');
  const setup = await first(env.OPS, 'SELECT revision FROM ops_support_review_intake WHERE id=1');
  if (!setup || input.expectedRevision !== setup.revision) issue('The review email setting changed. Reload and try again.', 409, 'SUPPORT_REVIEW_CHANGED');
  let email = '';
  if (input.enabled) { const g = await first(env.OPS, 'SELECT email FROM ops_gmail_accounts WHERE user_id=?', [user.id]); if (!g) issue('Connect the Gmail that receives the review emails first (Calls & email), then turn this on.', 409, 'SUPPORT_REVIEWS_NO_GMAIL'); email = g.email; }
  const time = iso(), ev = eventStatement(env, user, 'support_review_intake_changed', 'support_reviews', '', input.enabled ? 'on' : 'off', email);
  const results = await batch(env.OPS, [env.OPS.prepare("UPDATE ops_support_review_intake SET enabled=?,mailbox_user_id=?,mailbox_email=?,checked_through=CASE WHEN ? THEN checked_through ELSE NULL END,last_state='',last_message='',revision=revision+1,updated_by=?,updated_at=? WHERE id=1 AND revision=?").bind(input.enabled ? 1 : 0, input.enabled ? user.id : '', email, input.enabled && 1 || 0, user.id, time, setup.revision), ev.statement]);
  if (Number(results?.[0]?.meta?.changes || 0) !== 1) issue('The review email setting changed. Reload and try again.', 409, 'SUPPORT_REVIEW_CHANGED');
  return { ok: true, enabled: input.enabled, mailboxEmail: email };
 }
 if (intent === 'check_now') {
  fields(input, ['intent']);
  if (!a.admin) issue('Only an admin can check the review mailbox now.', 403, 'SUPPORT_REVIEWS_FORBIDDEN');
  const intake = await runSupportReviewIntake(env), routing = await assignSupportReviews(env, { limit: 10 });
  return { ok: true, intake, routing };
 }
 const row = await loadReview(env, input.id);
 if (intent === 'suggest') {
  fields(input, ['intent', 'id']);
  if (!canWork(a, user, row)) issue('Only the person this review is assigned to can draft its reply.', 403, 'SUPPORT_REVIEWS_FORBIDDEN');
  const used = await first(env.OPS, "SELECT count(*) AS n FROM events WHERE actor_id=? AND action='support_review_suggested' AND julianday(created_at)>=julianday('now','-1 day')", [user.id]);
  if (Number(used?.n || 0) >= SUGGESTIONS_PER_DAY) issue('You have used today’s AI drafts. Write this reply yourself or try again tomorrow.', 429, 'SUPPORT_REVIEWS_LIMIT');
  const result = await suggestReply(env, row);
  await eventStatement(env, user, 'support_review_suggested', 'support_reviews', row.id, result.source).statement.run();
  return { ok: true, id: row.id, ...result };
 }
 if (intent === 'save_draft') {
  fields(input, ['intent', 'id', 'expectedRevision', 'draft']); expected(row, input);
  if (!canWork(a, user, row) || !OPEN.includes(row.status)) issue('Only the person this review is assigned to can save its reply.', 403, 'SUPPORT_REVIEWS_FORBIDDEN');
  return { ok: true, review: await update(env, user, row, 'draft=?', [text(input.draft, MAX_TEXT, 'reply')], 'support_review_draft_saved', 'saved') };
 }
 if (intent === 'mark_replied') {
  fields(input, ['intent', 'id', 'expectedRevision', 'reply']); expected(row, input);
  if (!(a.handler && row.assigned_to === user.id) || row.status !== 'assigned') issue('Only the Support team member this review is assigned to can mark it replied.', 403, 'SUPPORT_REVIEWS_FORBIDDEN');
  const reply = text(input.reply, MAX_TEXT, 'reply you posted', 2), time = iso();
  return { ok: true, review: await update(env, user, row, "status='replied',reply=?,draft=?,done_by=?,done_name=?,done_at=?", [reply, reply, user.id, String(user.name || 'Support team member').slice(0, 200), time], 'support_review_replied', 'replied') };
 }
 if (intent === 'close') {
  fields(input, ['intent', 'id', 'expectedRevision']); expected(row, input);
  if (!canWork(a, user, row) || !OPEN.includes(row.status)) issue('Only the assigned Support team member or a manager can close this review.', 403, 'SUPPORT_REVIEWS_FORBIDDEN');
  return { ok: true, review: await update(env, user, row, "status='closed',done_by=?,done_name=?,done_at=?", [user.id, String(user.name || 'Team member').slice(0, 200), iso()], 'support_review_closed', 'no_reply_needed') };
 }
 if (intent === 'reopen') {
  fields(input, ['intent', 'id', 'expectedRevision']); expected(row, input);
  if (OPEN.includes(row.status) || !(a.manage || (a.handler && row.done_by === user.id))) issue('Only a manager or the person who finished this review can reopen it.', 403, 'SUPPORT_REVIEWS_FORBIDDEN');
  const back = row.assigned_to ? 'assigned' : 'new';
  return { ok: true, review: await update(env, user, row, "status=?,done_by='',done_name='',done_at=NULL", [back], 'support_review_reopened', back) };
 }
 if (intent === 'take') {
  fields(input, ['intent', 'id', 'expectedRevision']); expected(row, input);
  if (!a.handler) issue('Only Support team members can take a review.', 403, 'SUPPORT_REVIEWS_FORBIDDEN');
  if (row.status !== 'new' || row.assigned_to) issue('Someone else already has this review.', 409, 'SUPPORT_REVIEW_CHANGED');
  const time = iso();
  return { ok: true, review: await update(env, user, row, "status='assigned',assigned_to=?,assigned_name=?,assigned_at=?", [user.id, String(user.name || 'Support team member').slice(0, 200), time], 'support_review_taken', 'assigned') };
 }
 if (intent === 'assign') {
  fields(input, ['intent', 'id', 'expectedRevision', 'userId']); expected(row, input);
  if (!a.manage) issue('Only managers and admins can reassign reviews.', 403, 'SUPPORT_REVIEWS_FORBIDDEN');
  if (!OPEN.includes(row.status)) issue('Reopen this review before reassigning it.', 409, 'SUPPORT_REVIEW_CHANGED');
  if (input.userId === '') return { ok: true, review: await update(env, user, row, "status='new',assigned_to='',assigned_name='',assigned_at=NULL", [], 'support_review_unassigned', 'new') };
  if (typeof input.userId !== 'string' || !input.userId || input.userId.length > 200) issue('Choose a Support team member.');
  const person = await activePerson(env, input.userId);
  if (!person || !await isSupportMember(env, person.id)) issue('Reviews can only go to active Support team members.', 409, 'SUPPORT_REVIEWS_NOT_SUPPORT');
  const time = iso();
  return { ok: true, review: await update(env, user, row, "status='assigned',assigned_to=?,assigned_name=?,assigned_at=?", [person.id, String(person.name || 'Support team member').slice(0, 200), time], 'support_review_reassigned', 'assigned', JSON.stringify({ assignedTo: person.id })) };
 }
 issue('Unsupported review change.');
}

export const SUPPORT_REVIEW_STATUSES = STATUSES;
