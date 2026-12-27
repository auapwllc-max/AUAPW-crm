/** Team dashboards: one admin page with a card per working team (Sales, Billing, Buying & Shipping,
 * Support), built only from counts. Read only: it writes nothing and needs no new tables.
 *
 * Who sees what: administrators see every card. A team manager sees the cards of the teams they manage.
 * The Billing card follows the finance desk's own rule (administrators and managers).
 * Billing members are the finance desk members (ops_finance_members); the other teams use ops_team_members.
 *
 * Privacy: only stage, status and money totals are selected. No customer names, emails, phone numbers,
 * addresses, VINs, card data or tracking numbers are read. Staff are listed by display name.
 * A table that is not set up yet makes its numbers null ("not set up"), never an error for the whole page. */
import { rank, staffList, sourceDb } from './data.js';
import { teamScope, businessDayStart } from './oversight.js';
import { orderPortalSummary } from './order-desk.js';

export const DASHBOARD_TEAMS = Object.freeze([
  { key: 'sales', label: 'Sales', memberTeams: ['sales'] },
  { key: 'billing', label: 'Billing', memberTeams: [] },
  { key: 'buying_shipping', label: 'Buying & Shipping', memberTeams: ['buying', 'shipping'] },
  { key: 'support', label: 'Support', memberTeams: ['support'] },
]);

/** The order desk team portal each card opens, and the other pages each team works in.
 * "Open as this team" goes to the team's own portal, the same page its agents use. */
export const TEAM_PORTAL = Object.freeze({ sales: 'sales', billing: 'billing', buying_shipping: 'shipping', support: 'support' });
export const TEAM_VIEWS = Object.freeze({
  sales: [{ route: 'portal/sales', label: 'Open Sales portal', main: true }, { route: 'oversight/board', label: 'Leads board' }],
  billing: [{ route: 'portal/billing', label: 'Open Billing portal', main: true }, { route: 'finance', label: 'Finance desk' }],
  buying_shipping: [{ route: 'portal/shipping', label: 'Open Buying & Shipping portal', main: true }, { route: 'logistics/shipments', label: 'Logistics' }],
  support: [{ route: 'portal/support', label: 'Open Support portal', main: true }, { route: 'records/tickets', label: 'Support tickets' }],
});

const OPEN_LEAD_STAGES = ['new', 'contacted', 'quote_sent', 'follow_up', 'negotiating', 'payment_pending'];
const OPEN_TICKET_STATUSES = ['open', 'awaiting_customer', 'in_progress'];
const CLOSED_CASES = ['resolved', 'won', 'lost'];

function issue(message, status = 400, code = 'TEAM_DASHBOARDS_INVALID_REQUEST') { const error = new Error(message); error.status = status; error.code = code; error.teamDashboards = true; throw error; }
/** A read that returns null when the table or database is not set up, so one missing piece never hides the page. */
async function soft(db, sql, params = []) { try { if (typeof db?.prepare !== 'function') return null; return (await db.prepare(sql).bind(...params).all()).results || []; } catch { return null; } }
const num = value => Number(value) || 0;
const cents = value => Math.round(num(value)) / 100;
/** First instant of this month in India time (the business's clock).
 * @param {number} [now] Milliseconds since the epoch. @returns {string} ISO timestamp. */
export function monthStart(now = Date.now()) {
  const offset = 330 * 60 * 1000, local = new Date(now + offset);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - offset).toISOString();
}

async function scopeFor(env, user) {
  const rows = await soft(env.OPS, 'SELECT user_id,team,is_manager FROM ops_team_members WHERE user_id=?', [user.id]);
  return teamScope(user, rows || []);
}

/** Which team cards this person may see.
 * @param {object} user Signed-in portal user. @param {object} scope Result of teamScope for that user.
 * @returns {string[]} Visible team keys in display order. */
export function visibleTeams(user, scope) {
  if (scope.admin) return DASHBOARD_TEAMS.map(team => team.key);
  const keys = DASHBOARD_TEAMS.filter(team => team.memberTeams.some(t => scope.managed.includes(t))).map(team => team.key);
  if (user.role === 'manager' && !keys.includes('billing')) keys.splice(1, 0, 'billing');
  return DASHBOARD_TEAMS.map(team => team.key).filter(key => keys.includes(key));
}

/** Portal meta for the UI. @param {object} user Signed-in portal user. @returns {{canRead:boolean,canSeeMoney:boolean}} */
export function teamDashboardsMeta(user) { return { canRead: rank(user) >= 3, canSeeMoney: canSeeMoney(user) }; }

function counter(rows, key = 'stage') { const out = {}; for (const row of rows || []) out[row[key]] = num(row.n); return out; }

async function salesNumbers(env, since) {
  const [stages, closed, checks] = await Promise.all([
    soft(env.OPS, "SELECT stage,COUNT(*) n FROM ops_record_stages WHERE module='leads' GROUP BY stage"),
    soft(env.OPS, "SELECT stage,COUNT(*) n FROM ops_record_stages WHERE module='leads' AND stage IN ('won','lost') AND updated_at>=? GROUP BY stage", [since]),
    soft(env.OPS, "SELECT COUNT(*) n FROM ops_stage_requests WHERE status='pending'"),
  ]);
  if (!stages) return { ready: false };
  const by = counter(stages), month = counter(closed);
  const won = month.won || 0, lost = month.lost || 0;
  return {
    ready: true,
    openLeads: OPEN_LEAD_STAGES.reduce((sum, key) => sum + (by[key] || 0), 0),
    stages: [['new', 'New'], ['contacted', 'Contacted'], ['quote_sent', 'Quote sent'], ['negotiating', 'Negotiating'], ['payment_pending', 'Payment pending']]
      .map(([key, label]) => ({ key, label, count: (by[key] || 0) + (key === 'negotiating' ? by.follow_up || 0 : 0) })),
    wonThisMonth: won, lostThisMonth: lost,
    winRate: won + lost ? Math.round(won / (won + lost) * 100) : null,
    managerChecks: checks ? num(checks[0]?.n) : null,
  };
}

async function billingNumbers(env, dayStart) {
  const today = dayStart.slice(0, 10);
  const [invoices, overdue, payments, uncharged] = await Promise.all([
    soft(env.OPS, "SELECT status,COUNT(*) n,COALESCE(SUM(total_cents-paid_cents),0) balance FROM ops_invoices WHERE status<>'void' GROUP BY status"),
    soft(env.OPS, "SELECT COUNT(*) n FROM ops_invoices WHERE status IN ('sent','partial') AND due_date<>'' AND due_date<?", [today]),
    soft(env.OPS, 'SELECT COUNT(*) n,COALESCE(SUM(amount_cents),0) total FROM ops_invoice_payments WHERE created_at>=?', [dayStart]),
    soft(env.OPS, "SELECT COUNT(*) n FROM ops_order_worksheets WHERE json_extract(fields_json,'$.charge_status') IN ('not_charged','payment_link','declined')"),
  ]);
  if (!invoices) return { ready: false };
  const by = {}; for (const row of invoices) by[row.status] = row;
  return {
    ready: true,
    draftInvoices: num(by.draft?.n),
    unpaidInvoices: num(by.sent?.n) + num(by.partial?.n),
    unpaidBalance: cents(num(by.sent?.balance) + num(by.partial?.balance)),
    overdueInvoices: overdue ? num(overdue[0]?.n) : null,
    paymentsToday: payments ? num(payments[0]?.n) : null,
    receivedToday: payments ? cents(payments[0]?.total) : null,
    ordersNotCharged: uncharged ? num(uncharged[0]?.n) : null,
  };
}

async function buyingShippingNumbers(env, since) {
  const [stages, delivered, delayed, exceptions] = await Promise.all([
    soft(env.OPS, "SELECT stage,COUNT(*) n FROM ops_record_stages WHERE module='orders' AND stage IN ('buying','ready_to_ship','shipped') GROUP BY stage"),
    soft(env.OPS, "SELECT COUNT(*) n FROM ops_record_stages WHERE module='orders' AND stage='delivered' AND updated_at>=?", [since]),
    soft(env.OPS, "SELECT COUNT(*) n FROM ops_order_worksheets WHERE json_extract(fields_json,'$.delivery_status')='delayed'"),
    soft(env.OPS, "SELECT COUNT(*) n FROM ops_shipments WHERE status='exception'"),
  ]);
  if (!stages) return { ready: false };
  const by = counter(stages);
  return {
    ready: true,
    toSource: by.buying || 0, readyToShip: by.ready_to_ship || 0, inTransit: by.shipped || 0,
    deliveredThisMonth: delivered ? num(delivered[0]?.n) : null,
    delayed: delayed ? num(delayed[0]?.n) : null,
    shipmentProblems: exceptions ? num(exceptions[0]?.n) : null,
  };
}

async function supportNumbers(env) {
  const [stages, cases, tickets] = await Promise.all([
    soft(env.OPS, "SELECT stage,COUNT(*) n FROM ops_record_stages WHERE module='orders' AND stage IN ('paid','support_confirming') GROUP BY stage"),
    soft(env.OPS, `SELECT kind,COUNT(*) n FROM ops_order_cases WHERE status NOT IN (${CLOSED_CASES.map(() => '?').join(',')}) GROUP BY kind`, CLOSED_CASES),
    soft(sourceDb(env, 'tickets'), `SELECT status,COUNT(*) n FROM tickets WHERE status IN (${OPEN_TICKET_STATUSES.map(() => '?').join(',')}) GROUP BY status`, OPEN_TICKET_STATUSES),
  ]);
  if (!stages) return { ready: false };
  const by = counter(stages), kinds = counter(cases, 'kind'), ticketBy = counter(tickets, 'status');
  return {
    ready: true,
    toConfirm: (by.paid || 0) + (by.support_confirming || 0),
    openCases: cases ? Object.values(kinds).reduce((s, n) => s + n, 0) : null,
    openChargebacks: cases ? kinds.chargeback || 0 : null,
    openTickets: tickets ? OPEN_TICKET_STATUSES.reduce((s, key) => s + (ticketBy[key] || 0), 0) : null,
    waitingOnCustomer: tickets ? ticketBy.awaiting_customer || 0 : null,
  };
}

async function members(env) {
  const [staff, teamRows, financeRows] = await Promise.all([
    staffList(env).catch(() => []),
    soft(env.OPS, 'SELECT user_id,team,is_manager FROM ops_team_members'),
    soft(env.OPS, 'SELECT user_id FROM ops_finance_members'),
  ]);
  const active = new Map((staff || []).filter(p => p.is_active !== 0 && p.is_active !== false).map(p => [p.id, p]));
  const person = (id, manager) => { const p = active.get(id); return p ? { id, name: p.name || 'Team member', manager: !!manager } : null; };
  const out = {};
  for (const team of DASHBOARD_TEAMS) {
    const seen = new Map();
    if (team.key === 'billing') for (const row of financeRows || []) { const p = person(row.user_id, false); if (p) seen.set(p.id, p); }
    else for (const row of teamRows || []) if (team.memberTeams.includes(row.team)) { const p = person(row.user_id, Number(row.is_manager) === 1); if (p) seen.set(p.id, { ...p, manager: p.manager || seen.get(p.id)?.manager || false }); }
    out[team.key] = { ready: team.key === 'billing' ? !!financeRows : !!teamRows, list: [...seen.values()].sort((a, b) => Number(b.manager) - Number(a.manager) || a.name.localeCompare(b.name)) };
  }
  return out;
}

/** GET /api/team-dashboards: one card per visible team.
 * @param {object} env Worker bindings. @param {object} user Signed-in portal user. @param {{now?:number}} [options]
 * @returns {Promise<object>} Scope, period starts and the team cards. */
export async function getTeamDashboards(env, user, { now = Date.now() } = {}) {
  if (!user?.id) issue('Sign in to see team dashboards.', 401, 'TEAM_DASHBOARDS_UNAUTHORIZED');
  if (rank(user) < 1) issue('Your account cannot see team dashboards.', 403, 'TEAM_DASHBOARDS_FORBIDDEN');
  const scope = await scopeFor(env, user);
  const keys = visibleTeams(user, scope);
  if (!keys.length) issue('Team dashboards are for team managers and administrators.', 403, 'TEAM_DASHBOARDS_FORBIDDEN');
  const since = monthStart(now), dayStart = businessDayStart(now);
  const loaders = { sales: () => salesNumbers(env, since), billing: () => billingNumbers(env, dayStart), buying_shipping: () => buyingShippingNumbers(env, since), support: () => supportNumbers(env) };
  const [people, portals, ...numbers] = await Promise.all([members(env), orderPortalSummary(env, user).catch(() => null), ...keys.map(key => loaders[key]())]);
  const queueFor = key => { const portal = portals?.portals?.find(p => p.key === TEAM_PORTAL[key]); return portal ? portal.states.map(st => ({ key: st.key, label: st.label, count: st.count ?? null })) : null; };
  return {
    scope: scope.admin ? 'all' : 'managed',
    monthStart: since, dayStart, generatedAt: new Date(now).toISOString(),
    teams: keys.map((key, i) => {
      const team = DASHBOARD_TEAMS.find(t => t.key === key);
      return { key, label: team.label, queue: queueFor(key), numbers: numbers[i], members: people[key].list, membersReady: people[key].ready, views: TEAM_VIEWS[key] };
    }),
  };
}

/** First instant of this week (Monday) in India time.
 * @param {number} [now] Milliseconds since the epoch. @returns {string} ISO timestamp. */
export function weekStart(now = Date.now()) {
  const offset = 330 * 60 * 1000, day = 86400000;
  const localMidnight = Math.floor((now + offset) / day) * day;
  const weekday = (new Date(localMidnight).getUTCDay() + 6) % 7;
  return new Date(localMidnight - weekday * day - offset).toISOString();
}
/** India-time calendar date (YYYY-MM-DD) of an instant. */
const indiaDate = iso => new Date(Date.parse(iso) + 330 * 60 * 1000).toISOString().slice(0, 10);
function parseSheet(json) { try { const v = JSON.parse(json || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } }
/** Worksheet money fields are whole cents. A missing or unreadable value is null, never zero. */
const centsField = (fields, key) => Number.isSafeInteger(fields[key]) && fields[key] >= 0 ? fields[key] : null;
function sheetCost(fields) {
  const parts = ['yard_price', 'yard_shipping', 'other_costs'].map(key => centsField(fields, key));
  return parts[0] === null ? null : parts.reduce((sum, v) => sum + (v || 0), 0);
}
const PROCESSING_STAGES = ['paid', 'support_confirming', 'buying', 'ready_to_ship', 'shipped'];
const UNPAID_CHARGES = ['not_charged', 'payment_link', 'declined'];

/** Money board: who may see it. The same rule as the finance desk: administrators and manager-role accounts. */
export function canSeeMoney(user) { return rank(user) >= 4 || user?.role === 'manager'; }

/** GET /api/team-dashboards/money — sold, purchased, still processing and still to process.
 * Sold = selling price on order worksheets started in the period. Purchased = yard price, yard shipping and
 * other costs on worksheets whose yard was paid in the period. Processing and to-process are as of now.
 * @param {object} env Worker bindings. @param {object} user Signed-in portal user. @param {{now?:number}} [options]
 * @returns {Promise<object>} Period totals, processing, to-process and the last 14 days. */
export async function getMoneyBoard(env, user, { now = Date.now() } = {}) {
  if (!user?.id) issue('Sign in to see the money board.', 401, 'TEAM_DASHBOARDS_UNAUTHORIZED');
  if (!canSeeMoney(user)) issue('The money board is for administrators and managers.', 403, 'TEAM_DASHBOARDS_FORBIDDEN');
  const periods = [['today', 'Today', businessDayStart(now)], ['week', 'This week', weekStart(now)], ['month', 'This month', monthStart(now)]];
  const dayFrom = new Date(Date.parse(businessDayStart(now)) - 13 * 86400000).toISOString();
  const oldest = [periods[2][2], dayFrom].sort()[0];
  const [sheets, stages, cases, leads] = await Promise.all([
    soft(env.OPS, 'SELECT order_id,fields_json,created_at FROM ops_order_worksheets WHERE created_at>=? OR json_extract(fields_json,\'$.yard_paid_on\')>=? OR order_id IN (SELECT record_id FROM ops_record_stages WHERE module=\'orders\' AND stage IN (' + PROCESSING_STAGES.map(() => '?').join(',') + ')) OR json_extract(fields_json,\'$.charge_status\') IN (' + UNPAID_CHARGES.map(() => '?').join(',') + ') LIMIT 5000', [oldest, indiaDate(oldest), ...PROCESSING_STAGES, ...UNPAID_CHARGES]),
    soft(env.OPS, "SELECT record_id,stage FROM ops_record_stages WHERE module='orders' AND stage IN (" + PROCESSING_STAGES.map(() => '?').join(',') + ')', PROCESSING_STAGES),
    soft(env.OPS, 'SELECT created_at,customer_refund_cents,return_shipping_cents,replacement_cost_cents,replacement_shipping_cents,yard_refund_cents FROM ops_order_cases WHERE created_at>=?', [oldest]),
    soft(env.OPS, "SELECT COUNT(*) n FROM ops_record_stages WHERE module='leads' AND stage='payment_pending'"),
  ]);
  if (!sheets) return { ready: false, generatedAt: new Date(now).toISOString() };
  const parsed = sheets.map(row => ({ id: row.order_id, created: row.created_at, f: parseSheet(row.fields_json) }));
  const processingIds = new Set((stages || []).map(row => row.record_id));
  const summary = from => {
    const fromDate = indiaDate(from);
    const sold = parsed.filter(s => s.created >= from && centsField(s.f, 'selling_price') !== null);
    const bought = parsed.filter(s => typeof s.f.yard_paid_on === 'string' && s.f.yard_paid_on >= fromDate && sheetCost(s.f) !== null);
    const withCost = sold.filter(s => sheetCost(s.f) !== null);
    const after = (cases || []).filter(c => c.created_at >= from).reduce((sum, c) => sum + num(c.customer_refund_cents) + num(c.return_shipping_cents) + num(c.replacement_cost_cents) + num(c.replacement_shipping_cents) - num(c.yard_refund_cents), 0);
    return {
      ordersSold: sold.length, sold: cents(sold.reduce((sum, s) => sum + centsField(s.f, 'selling_price'), 0)),
      ordersPurchased: bought.length, purchased: cents(bought.reduce((sum, s) => sum + sheetCost(s.f), 0)),
      knownProfit: cents(withCost.reduce((sum, s) => sum + centsField(s.f, 'selling_price') - sheetCost(s.f), 0)), ordersWithCost: withCost.length,
      afterSaleCost: cases ? cents(after) : null,
    };
  };
  const processing = parsed.filter(s => processingIds.has(s.id));
  const unpaid = parsed.filter(s => UNPAID_CHARGES.includes(s.f.charge_status));
  const days = [];
  for (let i = 13; i >= 0; i--) {
    const start = new Date(Date.parse(businessDayStart(now)) - i * 86400000).toISOString(), end = new Date(Date.parse(start) + 86400000).toISOString(), date = indiaDate(start);
    const sold = parsed.filter(s => s.created >= start && s.created < end && centsField(s.f, 'selling_price') !== null);
    const bought = parsed.filter(s => s.f.yard_paid_on === date && sheetCost(s.f) !== null);
    days.push({ date, ordersSold: sold.length, sold: cents(sold.reduce((sum, s) => sum + centsField(s.f, 'selling_price'), 0)), purchased: cents(bought.reduce((sum, s) => sum + sheetCost(s.f), 0)) });
  }
  return {
    ready: true, generatedAt: new Date(now).toISOString(),
    periods: periods.map(([key, label, from]) => ({ key, label, from, ...summary(from) })),
    processing: { orders: processingIds.size, value: cents(processing.reduce((sum, s) => sum + (centsField(s.f, 'selling_price') || 0), 0)), withoutPrice: [...processingIds].filter(id => !processing.some(s => s.id === id && centsField(s.f, 'selling_price') !== null)).length,
      byStage: PROCESSING_STAGES.map(stage => ({ stage, count: (stages || []).filter(row => row.stage === stage).length })) },
    toProcess: { ordersNotCharged: unpaid.length, value: cents(unpaid.reduce((sum, s) => sum + (centsField(s.f, 'selling_price') || 0), 0)), leadsPaymentPending: leads ? num(leads[0]?.n) : null },
    days,
  };
}

/** GET /api/team-dashboards/agents?team= — one row per agent with today's and this month's deals, sales and open work.
 * A won lead counts for the agent it is assigned to (or who moved it to Won). An order's sale counts for its Sales step
 * owner (or the agent assigned the order). Admins see every agent; team managers see their teams' agents.
 * @param {object} env Worker bindings. @param {object} user Signed-in portal user. @param {URLSearchParams} [params] team filter.
 * @param {{now?:number}} [options] @returns {Promise<object>} Team filter options, one row per agent and totals. */
export async function getAgentsBoard(env, user, params = new URLSearchParams(), { now = Date.now() } = {}) {
  if (!user?.id) issue('Sign in to see the agents board.', 401, 'TEAM_DASHBOARDS_UNAUTHORIZED');
  const scope = await scopeFor(env, user);
  if (!scope.admin && !scope.isManager) issue('The agents board is for team managers and administrators.', 403, 'TEAM_DASHBOARDS_FORBIDDEN');
  const teams = ['sales', 'support', 'buying', 'shipping'];
  const team = teams.includes(params.get('team')) ? params.get('team') : (scope.admin ? 'all' : scope.managed[0]);
  if (team !== 'all' && !scope.admin && !scope.managed.includes(team)) issue('You can see only the teams you manage.', 403, 'TEAM_DASHBOARDS_FORBIDDEN');
  const today = businessDayStart(now), month = monthStart(now);
  const [staff, memberRows, wonRows, sheetRows, openLeadRows, openSteps, activity, lastActive] = await Promise.all([
    staffList(env).catch(() => []),
    soft(env.OPS, 'SELECT user_id,team,is_manager FROM ops_team_members'),
    soft(env.OPS, "SELECT COALESCE(NULLIF(rs.assigned_to,''),st.updated_by) agent,st.updated_at FROM ops_record_stages st LEFT JOIN record_state rs ON rs.module='leads' AND rs.record_id=st.record_id WHERE st.module='leads' AND st.stage='won' AND st.updated_at>=?", [month]),
    soft(env.OPS, "SELECT w.fields_json,w.created_at,COALESCE(NULLIF(h.assigned_to,''),NULLIF(h.completed_by,''),rs.assigned_to,'') agent FROM ops_order_worksheets w LEFT JOIN ops_handoff_steps h ON h.module='orders' AND h.record_id=w.order_id AND h.team='sales' LEFT JOIN record_state rs ON rs.module='orders' AND rs.record_id=w.order_id WHERE w.created_at>=?", [month]),
    soft(env.OPS, "SELECT rs.assigned_to agent,COALESCE(st.stage,'new') stage,COUNT(*) n FROM record_state rs LEFT JOIN ops_record_stages st ON st.module='leads' AND st.record_id=rs.record_id WHERE rs.module='leads' AND rs.assigned_to<>'' AND rs.status NOT IN ('closed','confirmed','unable') AND COALESCE(st.stage,'new') NOT IN ('won','lost') GROUP BY rs.assigned_to,COALESCE(st.stage,'new')"),
    soft(env.OPS, "SELECT assigned_to agent,COUNT(*) n FROM ops_handoff_steps WHERE module='orders' AND status='assigned' AND assigned_to<>'' GROUP BY assigned_to"),
    soft(env.OPS, 'SELECT actor_id agent,COUNT(*) n FROM events WHERE created_at>=? GROUP BY actor_id', [today]),
    soft(env.OPS, 'SELECT actor_id agent,MAX(created_at) at FROM events GROUP BY actor_id'),
  ]);
  const byUser = new Map(); for (const row of memberRows || []) { if (!byUser.has(row.user_id)) byUser.set(row.user_id, []); byUser.get(row.user_id).push(row); }
  const active = (staff || []).filter(p => p.is_active !== 0 && p.is_active !== false && rank(p) > 0);
  const visible = active.filter(p => {
    const own = byUser.get(p.id) || [], ownTeams = own.map(r => r.team).concat(!own.length && p.role === 'sales' ? ['sales'] : []);
    if (!scope.admin && !ownTeams.some(t => scope.managed.includes(t))) return false;
    if (!scope.admin && p.id === user.id) return false;
    return team === 'all' || ownTeams.includes(team);
  });
  const leadStages = [['new', 'New'], ['contacted', 'Contacted'], ['quote_sent', 'Quote sent'], ['negotiating', 'Negotiating'], ['payment_pending', 'Payment pending']];
  const agents = visible.map(p => {
    const won = (wonRows || []).filter(r => r.agent === p.id), sold = (sheetRows || []).filter(r => r.agent === p.id).map(r => ({ at: r.created_at, f: parseSheet(r.fields_json) })).filter(s => centsField(s.f, 'selling_price') !== null);
    const soldToday = sold.filter(s => s.at >= today), withCost = sold.filter(s => sheetCost(s.f) !== null);
    const stageCount = key => (openLeadRows || []).filter(r => r.agent === p.id && (r.stage === key || (key === 'negotiating' && r.stage === 'follow_up'))).reduce((sum, r) => sum + num(r.n), 0);
    const own = byUser.get(p.id) || [];
    return {
      id: p.id, name: p.name || 'Team member', role: p.role,
      teams: own.length ? own.map(r => ({ team: r.team, manager: Number(r.is_manager) === 1 })) : (p.role === 'sales' ? [{ team: 'sales', manager: false }] : []),
      dealsToday: won.filter(r => r.updated_at >= today).length, dealsMonth: won.length,
      salesToday: cents(soldToday.reduce((sum, s) => sum + centsField(s.f, 'selling_price'), 0)), ordersToday: soldToday.length,
      salesMonth: cents(sold.reduce((sum, s) => sum + centsField(s.f, 'selling_price'), 0)), ordersMonth: sold.length,
      profitMonth: withCost.length ? cents(withCost.reduce((sum, s) => sum + centsField(s.f, 'selling_price') - sheetCost(s.f), 0)) : null,
      openLeads: leadStages.map(([key, label]) => ({ key, label, count: stageCount(key) })),
      openOrderSteps: num((openSteps || []).find(r => r.agent === p.id)?.n),
      actionsToday: num((activity || []).find(r => r.agent === p.id)?.n), lastActiveAt: (lastActive || []).find(r => r.agent === p.id)?.at || null,
    };
  }).sort((a, b) => b.salesMonth - a.salesMonth || b.dealsMonth - a.dealsMonth || a.name.localeCompare(b.name));
  const sum = key => Math.round(agents.reduce((s, a) => s + (a[key] || 0), 0) * 100) / 100;
  return {
    team, teams: (scope.admin ? ['all', ...teams] : scope.managed).map(key => ({ key, label: key === 'all' ? 'All staff' : key[0].toUpperCase() + key.slice(1) })),
    today, monthStart: month, generatedAt: new Date(now).toISOString(), agents,
    totals: { agents: agents.length, dealsToday: sum('dealsToday'), dealsMonth: sum('dealsMonth'), salesToday: sum('salesToday'), salesMonth: sum('salesMonth') },
  };
}

/** Routes for worker.js: GET /api/team-dashboards, /money and /agents.
 * @param {Request} request @param {object} env @param {object} user @param {URL} url @param {{json:Function,headers:object}} helpers
 * @returns {Promise<Response|null>} The response, or null for any other path. */
export async function handleTeamDashboardsApi(request, env, user, url, { json, headers }) {
  const path = url.pathname;
  if (!['/api/team-dashboards', '/api/team-dashboards/money', '/api/team-dashboards/agents'].includes(path)) return null;
  if (request.method !== 'GET') return json({ error: 'Team dashboards are read-only.' }, 405, headers);
  try {
    if (path.endsWith('/money')) return json(await getMoneyBoard(env, user), 200, headers);
    if (path.endsWith('/agents')) return json(await getAgentsBoard(env, user, url.searchParams), 200, headers);
    return json(await getTeamDashboards(env, user), 200, headers);
  }
  catch (error) { if (!error?.teamDashboards) throw error; return json({ error: error.message, code: error.code }, error.status || 400, headers); }
}
