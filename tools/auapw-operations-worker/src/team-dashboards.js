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
import { rank, staffList } from './data.js';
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
/** First instant of this month in India time (the business's clock), as ISO. */
export function monthStart(now = Date.now()) {
  const offset = 330 * 60 * 1000, local = new Date(now + offset);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - offset).toISOString();
}

async function scopeFor(env, user) {
  const rows = await soft(env.OPS, 'SELECT user_id,team,is_manager FROM ops_team_members WHERE user_id=?', [user.id]);
  return teamScope(user, rows || []);
}

/** Which team cards this person may see. */
export function visibleTeams(user, scope) {
  if (scope.admin) return DASHBOARD_TEAMS.map(team => team.key);
  const keys = DASHBOARD_TEAMS.filter(team => team.memberTeams.some(t => scope.managed.includes(t))).map(team => team.key);
  if (user.role === 'manager' && !keys.includes('billing')) keys.splice(1, 0, 'billing');
  return DASHBOARD_TEAMS.map(team => team.key).filter(key => keys.includes(key));
}

export function teamDashboardsMeta(user) { return { canRead: rank(user) >= 3 }; }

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
    soft(env.READ, `SELECT status,COUNT(*) n FROM tickets WHERE status IN (${OPEN_TICKET_STATUSES.map(() => '?').join(',')}) GROUP BY status`, OPEN_TICKET_STATUSES),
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

/** GET /api/team-dashboards */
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

/** Routes for worker.js. Returns null for any other path. */
export async function handleTeamDashboardsApi(request, env, user, url, { json, headers }) {
  if (url.pathname !== '/api/team-dashboards') return null;
  if (request.method !== 'GET') return json({ error: 'Team dashboards are read-only.' }, 405, headers);
  try { return json(await getTeamDashboards(env, user), 200, headers); }
  catch (error) { if (!error?.teamDashboards) throw error; return json({ error: error.message, code: error.code }, error.status || 400, headers); }
}
