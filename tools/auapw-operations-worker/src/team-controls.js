/** Team controls for managers (dashboards-schema.sql, OPS only):
 * - work limits: the most open work automatic assignment gives one agent (team managers and admins set them);
 * - access level and assistant switch per person (administrators set them): Limited agents see only the
 *   leads and orders assigned to them, and the assistant switch turns that person's Popat off;
 * - agent results: closed this and last month, pending, in progress and known-cost profit.
 * Until the schema is applied every account keeps today's behaviour: no limits, All access, assistant on. */
import { rank, staffList } from './data.js';
import { teamScope } from './oversight.js';
import { getDashboardMetrics } from './dashboard-metrics.js';
import { reportingPeriods } from './periods.js';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const STORAGE = 'Team controls are not set up yet. Apply dashboards-schema.sql to the operations database.';

function issue(message, status = 400, code = 'OVERSIGHT_INVALID_REQUEST') { const error = new Error(message); error.status = status; error.code = code; error.oversight = true; throw error; }
function missing(error) { return /no such table|no such column/i.test(String(error?.message || '')); }
async function optional(db, sql, params = []) { try { if (typeof db?.prepare !== 'function') return null; return (await db.prepare(sql).bind(...params).all()).results || []; } catch { return null; } }
function fields(value, allowed) { if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) issue('This request contains unsupported fields.'); }
async function verify(user, verifySession) {
  if (typeof verifySession !== 'function') issue('Your current sign-in must be verified before saving.', 401, 'OVERSIGHT_SESSION_CHANGED');
  let live = null; try { live = await verifySession(); } catch { live = null; }
  if (!live || live.id !== user.id || live.role !== user.role) issue('Your account or role changed. Reload before saving.', 403, 'OVERSIGHT_SESSION_CHANGED');
}
async function scopeOf(env, user) { const own = await optional(env.OPS, 'SELECT user_id,team,is_manager FROM ops_team_members WHERE user_id=?', [user.id]) || []; return teamScope(user, own); }
async function canManagePerson(env, user, userId) {
  const scope = await scopeOf(env, user); if (scope.admin) return true;
  if (!scope.isManager) return false;
  const theirs = await optional(env.OPS, 'SELECT team FROM ops_team_members WHERE user_id=?', [userId]) || [];
  return theirs.some(row => scope.managed.includes(row.team));
}

/* ---------- open work and work limits ---------- */
/** Open work for one agent: active handoff steps plus assigned leads that are not Won or Lost. */
const OPEN_WORK = id => `((SELECT count(*) FROM ops_handoff_steps s WHERE s.assigned_to=${id} AND s.status='assigned')+(SELECT count(*) FROM record_state r LEFT JOIN ops_record_stages st ON st.module=r.module AND st.record_id=r.record_id WHERE r.module='leads' AND r.assigned_to=${id} AND COALESCE(st.stage,'new') NOT IN ('won','lost')))`;
/** Ids among the candidates who already have as much open work as their limit allows. Missing storage means no limits. */
export async function atLimit(env, userIds) {
  const ids = [...new Set((userIds || []).filter(Boolean))]; if (!ids.length) return new Set();
  const found = await optional(env.OPS, `SELECT l.user_id FROM ops_assignment_limits l WHERE l.user_id IN (SELECT value FROM json_each(?)) AND l.max_open<=${OPEN_WORK('l.user_id')}`, [JSON.stringify(ids)]);
  return new Set((found || []).map(row => row.user_id));
}
/** Work limit, open work and access level for each person.
 * @param {object} env Worker bindings. @param {string[]} userIds Staff account ids.
 * @returns {Promise<{ready:boolean,byUser:Map<string,object>}>} */
export async function workControls(env, userIds) {
  const ids = JSON.stringify([...new Set(userIds || [])]);
  const [limits, open, access] = await Promise.all([
    optional(env.OPS, 'SELECT user_id,max_open,revision FROM ops_assignment_limits WHERE user_id IN (SELECT value FROM json_each(?))', [ids]),
    optional(env.OPS, `SELECT value AS user_id,${OPEN_WORK('value')} AS open_work FROM json_each(?)`, [ids]),
    optional(env.OPS, 'SELECT user_id,access_level,assistant_enabled,revision FROM ops_member_access WHERE user_id IN (SELECT value FROM json_each(?))', [ids]),
  ]);
  const map = new Map();
  for (const id of JSON.parse(ids)) {
    const limit = limits?.find(row => row.user_id === id), work = open?.find(row => row.user_id === id), level = access?.find(row => row.user_id === id);
    map.set(id, { maxOpen: limit ? Number(limit.max_open) : null, limitRevision: limit ? Number(limit.revision) : 0, openWork: work ? Number(work.open_work) : null, accessLevel: level?.access_level || (access ? DEFAULT_ACCESS : 'all'), assistantEnabled: level ? Number(level.assistant_enabled) === 1 : true, accessRevision: level ? Number(level.revision) : 0 });
  }
  return { ready: limits !== null && access !== null, byUser: map };
}
/** Team managers set limits for their own team's agents; administrators for everyone. null removes the limit. */
export async function saveWorkLimit(env, user, input, { verifySession } = {}) {
  fields(input, ['requestId', 'userId', 'maxOpen', 'expectedRevision']);
  if (typeof input.requestId !== 'string' || !UUID.test(input.requestId)) issue('A valid request reference is required.');
  if (typeof input.userId !== 'string' || !input.userId || input.userId.length > 200) issue('Choose an agent.');
  if (input.maxOpen !== null && (!Number.isInteger(input.maxOpen) || input.maxOpen < 1 || input.maxOpen > 500)) issue('Enter a limit from 1 to 500, or leave it empty for no limit.');
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) issue('Reload the current revision before saving.');
  if (!(await canManagePerson(env, user, input.userId))) issue('Only this agent’s team manager or an administrator can set their work limit.', 403, 'OVERSIGHT_FORBIDDEN');
  await verify(user, verifySession);
  const person = (await staffList(env)).find(item => item.id === input.userId && Number(item.is_active) === 1);
  if (!person || !['sales', 'staff'].includes(person.role)) issue('Choose an active Sales or Staff agent.');
  const time = new Date().toISOString(), expected = input.expectedRevision;
  try {
    const result = input.maxOpen === null
      ? await env.OPS.prepare('DELETE FROM ops_assignment_limits WHERE user_id=? AND revision=?').bind(input.userId, expected).run()
      : expected === 0
        ? await env.OPS.prepare('INSERT INTO ops_assignment_limits(user_id,max_open,revision,updated_by,updated_at) VALUES(?,?,1,?,?) ON CONFLICT(user_id) DO NOTHING').bind(input.userId, input.maxOpen, user.id, time).run()
        : await env.OPS.prepare('UPDATE ops_assignment_limits SET max_open=?,revision=revision+1,updated_by=?,updated_at=? WHERE user_id=? AND revision=?').bind(input.maxOpen, user.id, time, input.userId, expected).run();
    if (Number(result.meta?.changes) !== 1 && !(input.maxOpen === null && expected === 0)) issue('Someone else changed this limit. Reload and try again.', 409, 'OVERSIGHT_CONFLICT');
    await env.OPS.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) VALUES(?,?,?,?,'work_limit_changed','oversight',?,'saved',?,?)").bind(crypto.randomUUID(), user.id, String(user.name || '').slice(0, 200), user.role, input.userId, input.maxOpen === null ? `Work limit removed for ${person.name || 'an agent'}.` : `Work limit for ${person.name || 'an agent'}: ${input.maxOpen} open items.`, time).run();
  } catch (error) { if (error?.oversight) throw error; if (missing(error)) issue(STORAGE, 503, 'OVERSIGHT_STORAGE_UNAVAILABLE'); throw error; }
  return { ok: true, control: (await workControls(env, [input.userId])).byUser.get(input.userId) };
}

/* ---------- access level and assistant switch ---------- */
/** Agents (sales and staff roles) with no saved access level see only their own work: Limited. An administrator can
 * switch any person to All on My team. Until dashboards-schema.sql is applied everyone keeps All. */
export const DEFAULT_ACCESS = 'limited';
/** Reads one person's saved access row. Fails closed: only a table that is not set up yet (before
 * dashboards-schema.sql) reads as missing; any other read error is treated as no saved row, so the agent stays
 * on DEFAULT_ACCESS instead of falling back to All.
 * @param {object} env Worker bindings. @param {string} userId Staff account id.
 * @returns {Promise<{row:object|null,missing:boolean}>} */
async function accessRow(env, userId) {
  if (typeof env?.OPS?.prepare !== 'function') return { row: null, missing: true };
  try { const rows = (await env.OPS.prepare('SELECT access_level,assistant_enabled FROM ops_member_access WHERE user_id=?').bind(userId).all()).results || []; return { row: rows[0] || null, missing: false }; }
  catch (error) { return { row: null, missing: /no such table/i.test(String(error?.message || '')) }; }
}
/** Gives the signed-in user a lazy access lookup, read only when a record or assistant route needs it (so a
 * refused request still makes no database call). A table not set up yet means All; no saved row, or a failed read, means DEFAULT_ACCESS. The assistant is on unless switched off. */
/** @param {object} env Worker bindings. @param {object} user Signed-in portal user.
 * @returns {object} The same user, plus loadAccess() for agents (managers and admins are returned unchanged). */
export function withMemberAccess(env, user) {
  if (!user?.id || rank(user) >= 3) return user;
  let pending = null;
  return { ...user, loadAccess() { return pending ??= accessRow(env, user.id).then(({ row, missing }) => row ? { accessLevel: row.access_level === 'limited' ? 'limited' : 'all', assistantEnabled: Number(row.assistant_enabled) === 1 } : { accessLevel: missing ? 'all' : DEFAULT_ACCESS, assistantEnabled: true }); } };
}
export async function assistantAllowed(user) { return typeof user?.loadAccess === 'function' ? (await user.loadAccess()).assistantEnabled : true; }
export async function requireAssistant(user) { if (!(await assistantAllowed(user))) { const error = new Error('Your assistant is turned off. An administrator can turn it on in My team.'); error.status = 403; error.code = 'OVERSIGHT_ASSISTANT_OFF'; error.oversight = true; throw error; } }
/** Administrators only. Managers and administrators always have All access and their assistant. */
export async function saveMemberAccess(env, user, input, { verifySession } = {}) {
  fields(input, ['requestId', 'userId', 'accessLevel', 'assistantEnabled', 'expectedRevision']);
  if (rank(user) < 4) issue('Only an administrator can change access levels and assistants.', 403, 'OVERSIGHT_FORBIDDEN');
  if (typeof input.requestId !== 'string' || !UUID.test(input.requestId)) issue('A valid request reference is required.');
  if (!['limited', 'all'].includes(input.accessLevel) || typeof input.assistantEnabled !== 'boolean') issue('Choose Limited or All and whether the assistant is on.');
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) issue('Reload the current revision before saving.');
  await verify(user, verifySession);
  const person = (await staffList(env)).find(item => item.id === input.userId && Number(item.is_active) === 1);
  if (!person || !['sales', 'staff'].includes(person.role)) issue('Access levels apply to active Sales and Staff accounts. Managers and administrators always see everything.');
  const time = new Date().toISOString(), expected = input.expectedRevision, assistant = input.assistantEnabled ? 1 : 0;
  try {
    const result = expected === 0
      ? await env.OPS.prepare('INSERT INTO ops_member_access(user_id,access_level,assistant_enabled,revision,updated_by,updated_at) VALUES(?,?,?,1,?,?) ON CONFLICT(user_id) DO NOTHING').bind(input.userId, input.accessLevel, assistant, user.id, time).run()
      : await env.OPS.prepare('UPDATE ops_member_access SET access_level=?,assistant_enabled=?,revision=revision+1,updated_by=?,updated_at=? WHERE user_id=? AND revision=?').bind(input.accessLevel, assistant, user.id, time, input.userId, expected).run();
    if (Number(result.meta?.changes) !== 1) issue('Someone else changed this person’s access. Reload and try again.', 409, 'OVERSIGHT_CONFLICT');
    await env.OPS.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) VALUES(?,?,?,?,'member_access_changed','oversight',?,?,?,?)").bind(crypto.randomUUID(), user.id, String(user.name || '').slice(0, 200), user.role, input.userId, input.accessLevel, `${person.name || 'Agent'}: ${input.accessLevel === 'limited' ? 'Limited' : 'All'} access, assistant ${input.assistantEnabled ? 'on' : 'off'}.`, time).run();
  } catch (error) { if (error?.oversight) throw error; if (missing(error)) issue(STORAGE, 503, 'OVERSIGHT_STORAGE_UNAVAILABLE'); throw error; }
  return { ok: true, control: (await workControls(env, [input.userId])).byUser.get(input.userId) };
}

/* ---------- agent results ---------- */
const FIRST_STEPS = ['new', 'contacted'], MIDDLE_STEPS = ['quote_sent', 'negotiating', 'payment_pending'];
async function closedBetween(env, agentId, from, to) {
  const row = (await optional(env.OPS, "SELECT sum(action='pipeline_stage_changed' AND module='leads' AND outcome='won') AS won,sum(action IN ('handoff_step_advanced','handoff_step_completed') AND module='orders') AS orders FROM events WHERE actor_id=? AND created_at>=? AND created_at<?", [agentId, from, to]))?.[0] || {};
  const won = Number(row.won || 0), orders = Number(row.orders || 0);
  return { wonLeads: won, orderSteps: orders, total: won + orders };
}
/** Agents see their own results; team managers see their teams' agents; administrators see everyone. */
export async function getAgentResults(env, viewer, agentId) {
  const id = agentId === 'me' ? viewer.id : agentId;
  if (typeof id !== 'string' || !id || id.length > 200) issue('Choose an agent.');
  if (id !== viewer.id && !(await canManagePerson(env, viewer, id))) issue('You can see only your own results.', 403, 'OVERSIGHT_FORBIDDEN');
  const person = id === viewer.id ? viewer : (await staffList(env)).find(item => item.id === id);
  if (!person || !['sales', 'staff'].includes(person.role)) issue('Results are for Sales and Staff agents. Use the dashboard for the whole business.', 404, 'OVERSIGHT_NOT_FOUND');
  const windows = reportingPeriods();
  const [thisMonth, lastMonth, leads, steps] = await Promise.all([
    closedBetween(env, id, windows.current.from, windows.asOf), closedBetween(env, id, windows.previous.from, windows.previous.to),
    optional(env.OPS, "SELECT COALESCE(st.stage,'new') AS stage,count(*) AS n FROM record_state r LEFT JOIN ops_record_stages st ON st.module=r.module AND st.record_id=r.record_id WHERE r.module='leads' AND r.assigned_to=? GROUP BY COALESCE(st.stage,'new')", [id]),
    optional(env.OPS, "SELECT count(*) AS n FROM ops_handoff_steps WHERE assigned_to=? AND status='assigned'", [id]),
  ]);
  const count = keys => (leads || []).filter(row => keys.includes(row.stage)).reduce((sum, row) => sum + Number(row.n), 0);
  let profit = null, profitNote = 'Profit is the margin on paid orders assigned to this agent where actual costs were entered. Orders without costs are left out.';
  try {
    const report = await getDashboardMetrics(env, { ...person, is_active: 1 }, { period: 'this_month' });
    const money = summary => Number.isFinite(summary?.financials?.margin?.amountCents) ? summary.financials.margin.amountCents : null;
    profit = { thisMonthCents: money(report.current), lastMonthCents: money(report.previous) };
  } catch (error) { profitNote = error?.status === 403 ? 'This agent does not work with orders, so there is no profit figure.' : 'Profit could not be calculated just now.'; }
  return {
    agent: { id, name: person.name || 'Agent', role: person.role }, viewer: id === viewer.id ? 'self' : 'manager',
    closed: { thisMonth, lastMonth }, pending: count(FIRST_STEPS), inProgress: count(MIDDLE_STEPS) + Number(steps?.[0]?.n || 0), profit, profitNote,
    note: 'Closed counts leads moved to Won and order steps handed to the next team.', timezone: windows.timezone, asOf: windows.asOf,
  };
}
