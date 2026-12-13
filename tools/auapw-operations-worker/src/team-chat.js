// Team chat and end-of-day reports (dashboard build phase 6).
// Everyone signed in reads one shared team chat. Each Sales or Staff agent's
// day report is posted into it automatically at the report time managers set
// (India time), once per agent per day. Agents with no recorded portal
// activity are listed in one notice instead of getting an empty report.
// Calls are not counted: the JustCall API is not connected.
import { rank, rows, one, event } from './data.js';
import { openWorkByAgent } from './agent-results.js';

const OFFSET_MS = 330 * 60000, HOUR = 3600000, DAY = 86400000;
const DEFAULT_SETTINGS = Object.freeze({ enabled: true, hour: 21, revision: 0 });
const MESSAGE_MAX = 2000, PAGE = 50, LATE_LIMIT = 3 * HOUR, CLAIM_MS = 10 * 60000;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const COUNT_KEYS = ['leadMoves', 'quotes', 'won', 'lost', 'orderMoves', 'handedOn', 'followUps', 'notes', 'opened'];
const ACTIVITY_SQL = `SELECT actor_id AS id,sum(action='record_opened') AS opened,sum(action='lead_stage_changed') AS leadMoves,sum(action='lead_stage_changed' AND outcome='quote_sent') AS quotes,sum(action='lead_stage_changed' AND outcome='won') AS won,sum(action='lead_stage_changed' AND outcome='lost') AS lost,sum(action='order_stage_changed') AS orderMoves,sum(action='order_handed_on') AS handedOn,sum(action='crm_followup_created') AS followUps,sum(action IN ('note_added','record_message_added')) AS notes FROM events WHERE created_at>? AND created_at<=? AND actor_id IN (SELECT value FROM json_each(?)) GROUP BY actor_id`;

function issue(message, status = 400, code = 'TEAM_CHAT_INVALID') { const error = new Error(message); error.status = status; error.code = code; error.teamChat = true; throw error; }
function missing(error) { return /no such table/i.test(String(error?.message || '')); }
function clean(value) { return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim(); }
function signedIn(user) {
  if (!user || typeof user.id !== 'string' || !user.id) issue('Sign in to use team chat.', 401, 'TEAM_CHAT_UNAUTHORIZED');
  if (user.is_active === 0 || user.is_active === false) issue('Your account is not active.', 403, 'TEAM_CHAT_FORBIDDEN');
  return user;
}
function isAgent(user) { return ['sales', 'staff'].includes(user?.role); }

/** The report day whose post time (hour:00 India time) most recently passed, and its 24-hour window. */
export function reportWindow(hour, now = Date.now()) {
  const date = new Date(now + OFFSET_MS - hour * HOUR).toISOString().slice(0, 10);
  const to = Date.parse(date + 'T00:00:00Z') + hour * HOUR - OFFSET_MS;
  return { date, from: new Date(to - DAY).toISOString(), to: new Date(to).toISOString() };
}
function nextDate(date) { return new Date(Date.parse(date + 'T00:00:00Z') + DAY).toISOString().slice(0, 10); }

/** Report time and on/off switch; defaults apply until a manager saves them. */
export async function dayReportSettings(env) {
  let row;
  try { row = await one(env.OPS, "SELECT value FROM settings WHERE key='dayReports'"); }
  catch (error) { if (missing(error)) return { ...DEFAULT_SETTINGS }; throw error; }
  if (!row) return { ...DEFAULT_SETTINGS };
  try {
    const value = JSON.parse(row.value);
    if (typeof value.enabled === 'boolean' && Number.isInteger(value.hour) && value.hour >= 0 && value.hour <= 23 && Number.isInteger(value.revision) && value.revision >= 1) return { enabled: value.enabled, hour: value.hour, revision: value.revision };
  } catch { }
  return { ...DEFAULT_SETTINGS };
}

/** Managers and the administrator change the report time or turn reports off. */
export async function saveDayReportSettings(env, user, input, { verifySession } = {}) {
  signedIn(user);
  if (rank(user) < 3) issue('Only managers and the administrator can change day reports.', 403, 'TEAM_CHAT_FORBIDDEN');
  if (!input || typeof input !== 'object' || typeof input.enabled !== 'boolean' || !Number.isInteger(input.hour) || input.hour < 0 || input.hour > 23 || !Number.isInteger(input.expectedRevision) || input.expectedRevision < 0) issue('Choose an hour from 0 to 23 and whether day reports are on.');
  if (typeof verifySession === 'function') { let live; try { live = await verifySession(); } catch { live = null; } if (!live || live.id !== user.id || rank(live) < 3) issue('Your account changed. Reload before saving.', 403, 'TEAM_CHAT_SESSION_CHANGED'); }
  const value = JSON.stringify({ enabled: input.enabled, hour: input.hour, revision: input.expectedRevision + 1 }), name = user.name || user.email || 'Manager';
  const result = input.expectedRevision === 0
    ? await env.OPS.prepare("INSERT INTO settings(key,value,updated_by,updated_at) VALUES('dayReports',?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(key) DO NOTHING").bind(value, user.id).run()
    : await env.OPS.prepare("UPDATE settings SET value=?,updated_by=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key='dayReports' AND json_extract(value,'$.revision')=?").bind(value, user.id, input.expectedRevision).run();
  if (Number(result.meta?.changes) !== 1) issue('Someone else changed the day report settings. Reload and try again.', 409, 'TEAM_CHAT_CONFLICT');
  await event(env, { ...user, name }, 'day_report_settings_saved', '', '', input.enabled ? 'on' : 'off', 'Report time ' + input.hour + ':00 India time');
  return dayReportSettings(env);
}

async function activeAgents(env) { return rows(env.READ, "SELECT id,name,email FROM users WHERE role IN ('sales','staff') AND is_active=1 ORDER BY name,id"); }

/** Day report numbers for each agent over one window. */
async function buildReports(env, agents, window) {
  if (!agents.length) return [];
  const [activity, open] = await Promise.all([rows(env.OPS, ACTIVITY_SQL, [window.from, window.to, JSON.stringify(agents.map(agent => agent.id))]), openWorkByAgent(env)]);
  const byAgent = new Map(activity.map(row => [row.id, row]));
  return agents.map(agent => {
    const counts = byAgent.get(agent.id) || {}, report = { from: window.from, to: window.to };
    for (const key of COUNT_KEYS) report[key] = Number(counts[key] || 0);
    const work = open.get(agent.id) || { pending: 0, inProgress: 0 };
    report.pending = work.pending; report.inProgress = work.inProgress; report.calls = null;
    return { agent, name: agent.name || agent.email || 'Agent', report, active: COUNT_KEYS.some(key => report[key] > 0) };
  });
}
function reportBody(name, r) {
  return [
    'Day report: ' + name,
    'Leads: ' + r.leadMoves + ' moved, ' + r.quotes + ' quotes sent, ' + r.won + ' won, ' + r.lost + ' lost',
    'Orders: ' + r.orderMoves + ' moved, ' + r.handedOn + ' handed to the next team',
    'Follow-ups set: ' + r.followUps + '. Notes: ' + r.notes + '. Records opened: ' + r.opened,
    'Open work now: ' + r.pending + ' pending, ' + r.inProgress + ' in progress',
    'Calls: not counted yet, because JustCall is not connected',
  ].join('\n');
}
function reportRow(entry, date, createdAt) {
  return { id: crypto.randomUUID(), kind: 'day_report', authorId: entry.agent.id, authorName: entry.name, authorRole: 'agent', body: reportBody(entry.name, entry.report), reportDate: date, reportJson: JSON.stringify(entry.report), createdAt };
}
const INSERT_ROWS = "INSERT OR IGNORE INTO ops_team_chat_messages(id,kind,author_id,author_name,author_role,body,report_date,report_json,created_at) SELECT json_extract(value,'$.id'),json_extract(value,'$.kind'),json_extract(value,'$.authorId'),json_extract(value,'$.authorName'),json_extract(value,'$.authorRole'),json_extract(value,'$.body'),json_extract(value,'$.reportDate'),json_extract(value,'$.reportJson'),json_extract(value,'$.createdAt') FROM json_each(?)";

/** True when the latest report time has passed (within three hours) and that day's reports are not yet posted. */
export async function dueDayReport(env, now = Date.now()) {
  try {
    const settings = await dayReportSettings(env); if (!settings.enabled) return null;
    const window = reportWindow(settings.hour, now); if (now - Date.parse(window.to) > LATE_LIMIT) return null;
    const run = await one(env.OPS, 'SELECT started_at,finished_at FROM ops_day_report_runs WHERE report_date=?', [window.date]);
    if (run?.finished_at || (run && now - Date.parse(run.started_at) < CLAIM_MS)) return null;
    return window;
  } catch (error) { if (missing(error)) return null; throw error; }
}

/** Posts every agent's report for the day that is due. Safe to run more than once. */
export async function postDueDayReports(env, now = Date.now()) {
  const due = await dueDayReport(env, now); if (!due) return { posted: 0, skipped: true };
  const createdAt = new Date(now).toISOString();
  const claim = await env.OPS.prepare('INSERT INTO ops_day_report_runs(report_date,started_at) VALUES(?,?) ON CONFLICT(report_date) DO UPDATE SET started_at=excluded.started_at WHERE ops_day_report_runs.finished_at IS NULL AND ops_day_report_runs.started_at<?').bind(due.date, createdAt, new Date(now - CLAIM_MS).toISOString()).run();
  if (Number(claim.meta?.changes) !== 1) return { posted: 0, skipped: true };
  const built = await buildReports(env, await activeAgents(env), due);
  const messages = built.filter(entry => entry.active).map(entry => reportRow(entry, due.date, createdAt));
  const quiet = built.filter(entry => !entry.active).map(entry => entry.name);
  if (quiet.length) messages.push({ id: crypto.randomUUID(), kind: 'notice', authorId: 'system', authorName: 'AUAPW portal', authorRole: 'system', body: ('No portal activity recorded today for: ' + quiet.join(', ')).slice(0, 4000), reportDate: due.date, reportJson: '', createdAt });
  await env.OPS.batch([
    env.OPS.prepare(INSERT_ROWS).bind(JSON.stringify(messages)),
    env.OPS.prepare('UPDATE ops_day_report_runs SET finished_at=?,posted=? WHERE report_date=?').bind(createdAt, messages.length, due.date),
  ]);
  return { posted: messages.length, date: due.date };
}

/** The agent's own report so far: from the last report time until now. */
async function ownWindow(env, now) {
  const settings = await dayReportSettings(env), last = reportWindow(settings.hour, now);
  return { date: nextDate(last.date), from: last.to, to: new Date(now).toISOString(), settings };
}
export async function previewMyDayReport(env, user, now = Date.now()) {
  signedIn(user);
  if (!isAgent(user)) issue('Day reports are for Sales and Staff agents.', 404, 'TEAM_CHAT_NOT_AGENT');
  const window = await ownWindow(env, now), [entry] = await buildReports(env, [user], window);
  let posted = null;
  try { posted = await one(env.OPS, "SELECT id,created_at FROM ops_team_chat_messages WHERE kind='day_report' AND author_id=? AND report_date=?", [user.id, window.date]); }
  catch (error) { if (!missing(error)) throw error; }
  return { report: entry.report, body: reportBody(entry.name, entry.report), reportDate: window.date, alreadyPosted: !!posted, postsAutomatically: window.settings.enabled, reportHour: window.settings.hour, timezone: 'Asia/Kolkata' };
}
/** Posts the agent's report now; the automatic report then skips them for this day. */
export async function postMyDayReport(env, user, input, now = Date.now()) {
  signedIn(user);
  if (!isAgent(user)) issue('Day reports are for Sales and Staff agents.', 404, 'TEAM_CHAT_NOT_AGENT');
  if (!input || typeof input.requestId !== 'string' || !UUID.test(input.requestId)) issue('This request is missing its reference. Reload and try again.');
  const window = await ownWindow(env, now), [entry] = await buildReports(env, [user], window), createdAt = new Date(now).toISOString();
  const row = { ...reportRow(entry, window.date, createdAt), id: input.requestId.toLowerCase() };
  try { await env.OPS.prepare(INSERT_ROWS).bind(JSON.stringify([row])).run(); }
  catch (error) { if (missing(error)) issue('Team chat is not set up yet. An administrator needs to apply the team chat update.', 503, 'TEAM_CHAT_UNAVAILABLE'); throw error; }
  const saved = await one(env.OPS, "SELECT * FROM ops_team_chat_messages WHERE kind='day_report' AND author_id=? AND report_date=?", [user.id, window.date]);
  if (!saved) issue('The report could not be confirmed. Reload the team chat to check.', 503, 'TEAM_CHAT_UNAVAILABLE');
  return { message: messageView(saved), duplicate: saved.id !== row.id };
}

function messageView(row) {
  let report = null; if (row.report_json) { try { report = JSON.parse(row.report_json); } catch { report = null; } }
  return { id: row.id, kind: row.kind, author: { id: row.author_id, name: row.author_name }, body: row.body, reportDate: row.report_date || null, report, createdAt: row.created_at };
}

/** Newest 50 messages (or the 50 before a given time), oldest first. */
export async function listTeamChat(env, user, params) {
  signedIn(user);
  const before = params?.get?.('before') || '';
  if (before && !Number.isFinite(Date.parse(before))) issue('Choose a valid time.');
  let list;
  try { list = await rows(env.OPS, 'SELECT * FROM ops_team_chat_messages WHERE (?=\'\' OR created_at<?) ORDER BY created_at DESC,id DESC LIMIT ?', [before, before, PAGE]); }
  catch (error) { if (missing(error)) return { ready: false, rows: [], settings: { ...DEFAULT_SETTINGS }, canManage: rank(user) >= 3, canReport: isAgent(user) }; throw error; }
  return { ready: true, rows: list.reverse().map(messageView), hasMore: list.length === PAGE, settings: await dayReportSettings(env), canManage: rank(user) >= 3, canReport: isAgent(user), timezone: 'Asia/Kolkata' };
}

/** Anyone signed in can write to the team chat. The request reference makes a resend safe. */
export async function postTeamChatMessage(env, user, input) {
  signedIn(user);
  if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['requestId', 'body'].includes(key))) issue('The message contains unsupported fields.');
  if (typeof input.requestId !== 'string' || !UUID.test(input.requestId)) issue('This message is missing its reference. Reload and try again.');
  const body = clean(input.body); if (!body || body.length > MESSAGE_MAX) issue('Write a message between 1 and 2,000 characters.');
  const id = input.requestId.toLowerCase();
  try { await env.OPS.prepare("INSERT OR IGNORE INTO ops_team_chat_messages(id,kind,author_id,author_name,author_role,body,created_at) VALUES(?,'message',?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))").bind(id, user.id, user.name || user.email || 'Team member', user.role || '', body).run(); }
  catch (error) { if (missing(error)) issue('Team chat is not set up yet. An administrator needs to apply the team chat update.', 503, 'TEAM_CHAT_UNAVAILABLE'); throw error; }
  const saved = await one(env.OPS, 'SELECT * FROM ops_team_chat_messages WHERE id=?', [id]);
  if (!saved || saved.author_id !== user.id || saved.kind !== 'message' || saved.body !== body) issue('This message reference already belongs to a different message.', 409, 'TEAM_CHAT_CONFLICT');
  return { message: messageView(saved) };
}
