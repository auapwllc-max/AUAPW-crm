import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';
import { SOURCE_COLUMNS } from '../src/schema.js';
import { getTeamDashboards, handleTeamDashboardsApi, visibleTeams, monthStart, teamDashboardsMeta, DASHBOARD_TEAMS } from '../src/team-dashboards.js';
import { teamScope } from '../src/oversight.js';

const ADMIN = { id: 'td-admin', name: 'Fixture Admin', role: 'admin', is_active: 1 };
const SALES_MGR = { id: 'td-sales-mgr', name: 'Fixture Sales Manager', role: 'manager', is_active: 1 };
const BS_MGR = { id: 'td-bs-mgr', name: 'Fixture Buying Manager', role: 'staff', is_active: 1 };
const SALES_A = { id: 'td-sales-a', name: 'Fixture Sales A', role: 'sales', is_active: 1 };
const SUPPORT_A = { id: 'td-support-a', name: 'Fixture Support A', role: 'staff', is_active: 1 };
const BILL_A = { id: 'td-bill-a', name: 'Fixture Billing A', role: 'staff', is_active: 1 };
const SHIP_A = { id: 'td-ship-a', name: 'Fixture Shipping A', role: 'staff', is_active: 1 };
const GONE = { id: 'td-gone', name: 'Fixture Former', role: 'sales', is_active: 0 };
const PEOPLE = [ADMIN, SALES_MGR, BS_MGR, SALES_A, SUPPORT_A, BILL_A, SHIP_A, GONE];
const EMAIL = 'customer@example.invalid', VIN = '1HGCM82633A004352';
const SCHEMAS = ['schema.sql', 'collaboration-schema.sql', 'oversight-schema.sql', 'pipeline-schema.sql', 'dashboards-schema.sql', 'finance-schema.sql', 'order-desk-schema.sql', 'logistics-schema.sql'];
const NOW = Date.parse('2026-12-13T12:00:00.000Z');

function fixture(t, { schemas = SCHEMAS } = {}) {
  const source = new DatabaseSync(':memory:'), ops = new DatabaseSync(':memory:');
  t.after(() => { source.close(); ops.close(); });
  for (const [table, columns] of Object.entries(SOURCE_COLUMNS)) source.exec(`CREATE TABLE "${table}" (${columns.map(c => '"' + c.key + '" ' + (c.sqlType || 'TEXT')).join(',')})`);
  for (const file of schemas) ops.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  const insert = (db, table, row) => { const k = Object.keys(row); db.prepare(`INSERT INTO "${table}" (${k.map(x => '"' + x + '"').join(',')}) VALUES(${k.map(() => '?').join(',')})`).run(...Object.values(row)); };
  for (const p of PEOPLE) insert(source, 'users', { ...p, email: p.id + '@example.invalid' });
  const bind = (db, name) => ({ prepare(query) { const bound = values => ({ bind: (...params) => bound(params), async first() { return db.prepare(query).get(...values) || null; }, async all() { return { results: db.prepare(query).all(...values) }; }, async run() { if (name === 'READ') throw new Error('Source writes are forbidden'); return { meta: { changes: db.prepare(query).run(...values).changes } }; } }); return bound([]); } });
  return { env: { OPS: bind(ops, 'OPS'), READ: bind(source, 'READ') }, ops, source, insert };
}
const at = '2026-12-10T08:00:00.000Z', lastMonth = '2026-11-20T08:00:00.000Z';
function seed(f) {
  const o = (table, row) => f.insert(f.ops, table, row);
  const member = (user_id, team, is_manager = 0) => o('ops_team_members', { user_id, team, is_manager, updated_by: ADMIN.id, updated_at: at });
  member(SALES_MGR.id, 'sales', 1); member(SALES_A.id, 'sales'); member(GONE.id, 'sales'); member(SUPPORT_A.id, 'support');
  member(BS_MGR.id, 'buying', 1); member(BS_MGR.id, 'shipping', 1); member(SHIP_A.id, 'shipping');
  o('ops_finance_members', { user_id: BILL_A.id, updated_by: ADMIN.id, updated_at: at });
  const stage = (module, record_id, stg, team, updated_at = at) => o('ops_record_stages', { module, record_id, stage: stg, team, revision: 1, last_request_id: 'r-' + record_id, updated_by: ADMIN.id, created_at: updated_at, updated_at });
  stage('leads', 'l1', 'new', 'sales'); stage('leads', 'l2', 'new', 'sales'); stage('leads', 'l3', 'quote_sent', 'sales'); stage('leads', 'l4', 'follow_up', 'sales');
  stage('leads', 'l5', 'won', 'sales'); stage('leads', 'l6', 'won', 'sales'); stage('leads', 'l7', 'lost', 'sales'); stage('leads', 'l8', 'won', 'sales', lastMonth);
  stage('orders', 'o1', 'paid', 'support'); stage('orders', 'o2', 'buying', 'buying'); stage('orders', 'o3', 'ready_to_ship', 'shipping');
  stage('orders', 'o4', 'shipped', 'shipping'); stage('orders', 'o5', 'delivered', 'shipping'); stage('orders', 'o6', 'delivered', 'shipping', lastMonth);
  o('ops_stage_requests', { id: 'sr1', module: 'leads', record_id: 'l4', from_stage: 'quote_sent', from_revision: 1, to_stage: 'negotiating', status: 'pending', requested_by: SALES_A.id, created_at: at });
  const invoice = (id, status, total, paid, due = '') => o('ops_invoices', { id, request_id: 'req-' + id, number: 'INV-' + id, customer_name: 'Fixture Customer', customer_email: EMAIL, items_json: '[]', subtotal_cents: total, total_cents: total, paid_cents: paid, status, due_date: due, created_by: ADMIN.id, created_at: at, updated_at: at });
  invoice('i1', 'draft', 100000, 0); invoice('i2', 'sent', 150000, 0, '2026-12-01'); invoice('i3', 'partial', 200000, 50000, '2026-12-30'); invoice('i4', 'paid', 90000, 90000); invoice('i5', 'void', 70000, 0);
  o('ops_invoice_payments', { id: 'p1', request_id: 'preq1', invoice_id: 'i3', method: 'zelle', amount_cents: 50000, received_at: '2026-12-13', recorded_by: BILL_A.id, created_at: '2026-12-13T09:00:00.000Z' });
  o('ops_invoice_payments', { id: 'p2', request_id: 'preq2', invoice_id: 'i4', method: 'card', amount_cents: 90000, received_at: '2026-12-10', recorded_by: BILL_A.id, created_at: at });
  const sheet = (order_id, fields) => o('ops_order_worksheets', { order_id, fields_json: JSON.stringify(fields), revision: 1, last_request_id: 'w-' + order_id, updated_by: ADMIN.id, created_at: at, updated_at: at });
  sheet('o1', { charge_status: 'payment_link' }); sheet('o2', { charge_status: 'charged' }); sheet('o4', { charge_status: 'charged', delivery_status: 'delayed' });
  const kase = (id, kind, status) => o('ops_order_cases', { id, order_id: 'o4', kind, status, issue: 'Fixture issue', revision: 1, last_request_id: 'c-' + id, opened_by: ADMIN.id, updated_by: ADMIN.id, created_at: at, updated_at: at });
  kase('c1', 'chargeback', 'open'); kase('c2', 'return', 'waiting_customer'); kase('c3', 'refund', 'resolved');
  o('ops_shipments', { id: 's1', reference: 'SHP-0001', order_id: 'o4', status: 'exception', revision: 1, last_request_id: 's-1', created_by: ADMIN.id, updated_by: ADMIN.id, created_at: at, updated_at: at });
  for (const [id, status] of [['t1', 'open'], ['t2', 'awaiting_customer'], ['t3', 'in_progress'], ['t4', 'closed']]) f.insert(f.source, 'tickets', { id, number: id, status, subject: 'Fixture', email: EMAIL, created_at: at, updated_at: at });
}
const card = (data, key) => data.teams.find(team => team.key === key);

test('the admin sees all four team cards with counts that match the seeded work', async t => {
  const f = fixture(t); seed(f);
  const data = await getTeamDashboards(f.env, ADMIN, { now: NOW });
  assert.equal(data.scope, 'all');
  assert.deepEqual(data.teams.map(team => team.key), ['sales', 'billing', 'buying_shipping', 'support']);
  assert.deepEqual(data.teams.map(team => team.label), ['Sales', 'Billing', 'Buying & Shipping', 'Support']);
  const sales = card(data, 'sales').numbers;
  assert.equal(sales.openLeads, 4); assert.equal(sales.wonThisMonth, 2); assert.equal(sales.lostThisMonth, 1); assert.equal(sales.winRate, 67); assert.equal(sales.managerChecks, 1);
  assert.equal(sales.stages.find(s => s.key === 'negotiating').count, 1, 'a lead saved at the retired Follow-up stage counts as Negotiating');
  const billing = card(data, 'billing').numbers;
  assert.equal(billing.draftInvoices, 1); assert.equal(billing.unpaidInvoices, 2); assert.equal(billing.unpaidBalance, 3000); assert.equal(billing.overdueInvoices, 1);
  assert.equal(billing.paymentsToday, 1); assert.equal(billing.receivedToday, 500); assert.equal(billing.ordersNotCharged, 1);
  const bs = card(data, 'buying_shipping').numbers;
  assert.deepEqual([bs.toSource, bs.readyToShip, bs.inTransit, bs.deliveredThisMonth, bs.delayed, bs.shipmentProblems], [1, 1, 1, 1, 1, 1]);
  const support = card(data, 'support').numbers;
  assert.deepEqual([support.toConfirm, support.openCases, support.openChargebacks, support.openTickets, support.waitingOnCustomer], [1, 2, 1, 3, 1]);
  assert.deepEqual(card(data, 'sales').members.map(m => [m.name, m.manager]), [['Fixture Sales Manager', true], ['Fixture Sales A', false]], 'managers first, inactive staff left out');
  assert.deepEqual(card(data, 'billing').members.map(m => m.name), ['Fixture Billing A'], 'Billing members are the finance desk members');
  assert.deepEqual(card(data, 'buying_shipping').members.map(m => m.name), ['Fixture Buying Manager', 'Fixture Shipping A'], 'one entry per person across Buying and Shipping');
  assert.deepEqual(card(data, 'billing').queue.map(st => st.label), ['To invoice', 'Invoiced', 'Paid'], 'the queue is the Billing portal\'s own states');
  assert.equal(card(data, 'billing').views[0].route, 'portal/billing'); assert.equal(card(data, 'buying_shipping').views[0].route, 'portal/shipping');
  assert.ok(data.teams.every(team => team.views.filter(v => v.main).length === 1), 'every card opens its own team portal');
  const text = JSON.stringify(data);
  assert.doesNotMatch(text, new RegExp(EMAIL.replace('.', '\\.') + '|' + VIN + '|Fixture Customer'), 'no customer details leave the server');
});

test('team managers see only their own teams, Billing follows the finance desk rule, agents are turned away', async t => {
  const f = fixture(t); seed(f);
  const salesMgr = await getTeamDashboards(f.env, SALES_MGR, { now: NOW });
  assert.deepEqual(salesMgr.teams.map(team => team.key), ['sales', 'billing'], 'a manager-role account also sees Billing, like the finance desk');
  const bsMgr = await getTeamDashboards(f.env, BS_MGR, { now: NOW });
  assert.deepEqual(bsMgr.teams.map(team => team.key), ['buying_shipping']);
  for (const agent of [SALES_A, SUPPORT_A, BILL_A]) await assert.rejects(getTeamDashboards(f.env, agent, { now: NOW }), error => error.status === 403 && error.code === 'TEAM_DASHBOARDS_FORBIDDEN');
  await assert.rejects(getTeamDashboards(f.env, null), error => error.status === 401);
  assert.deepEqual(visibleTeams(ADMIN, teamScope(ADMIN, [])), DASHBOARD_TEAMS.map(team => team.key));
  assert.equal(teamDashboardsMeta(ADMIN).canRead, true); assert.equal(teamDashboardsMeta(SALES_MGR).canRead, true); assert.equal(teamDashboardsMeta(SALES_A).canRead, false);
});

test('a database without the finance, order desk or logistics tables still shows the page with those numbers not set up', async t => {
  const f = fixture(t, { schemas: ['schema.sql', 'oversight-schema.sql', 'pipeline-schema.sql'] });
  const data = await getTeamDashboards(f.env, ADMIN, { now: NOW });
  assert.equal(card(data, 'sales').numbers.ready, true); assert.equal(card(data, 'sales').numbers.managerChecks, null);
  assert.equal(card(data, 'billing').numbers.ready, false); assert.equal(card(data, 'billing').membersReady, false);
  assert.equal(card(data, 'buying_shipping').numbers.delayed, null); assert.equal(card(data, 'support').numbers.openCases, null);
});

test('the month starts on the 1st in India time and the route is read-only', async t => {
  assert.equal(monthStart(Date.parse('2026-12-13T12:00:00.000Z')), '2026-11-30T18:30:00.000Z');
  assert.equal(monthStart(Date.parse('2026-11-30T19:00:00.000Z')), '2026-11-30T18:30:00.000Z', 'just after midnight on the 1st in India');
  const f = fixture(t); seed(f);
  const json = (data, status) => ({ data, status });
  assert.equal(await handleTeamDashboardsApi({ method: 'GET' }, f.env, ADMIN, new URL('http://x/api/other'), { json }), null);
  assert.equal((await handleTeamDashboardsApi({ method: 'POST' }, f.env, ADMIN, new URL('http://x/api/team-dashboards'), { json })).status, 405);
  assert.equal((await handleTeamDashboardsApi({ method: 'GET' }, f.env, SALES_A, new URL('http://x/api/team-dashboards'), { json })).status, 403);
  const ok = await handleTeamDashboardsApi({ method: 'GET' }, f.env, ADMIN, new URL('http://x/api/team-dashboards'), { json });
  assert.equal(ok.status, 200); assert.equal(ok.data.teams.length, 4);
});

test('the build packages the team dashboards page and the worker routes it', () => {
  const template = readFileSync(new URL('../src/ui.html', import.meta.url), 'utf8');
  assert.match(template, /__TEAM_DASHBOARDS_UI_STYLES__/); assert.match(template, /__TEAM_DASHBOARDS_UI_CODE__/);
  assert.ok(template.indexOf('__TEAM_DASHBOARDS_UI_CODE__') > template.indexOf('__ORDER_DESK_UI_CODE__'), 'loads after the order desk so it wraps the router last');
  const build = readFileSync(new URL('../scripts/build.mjs', import.meta.url), 'utf8');
  assert.match(build, /\['team-dashboards','TEAM_DASHBOARDS'\]/);
  const worker = readFileSync(new URL('../src/worker.js', import.meta.url), 'utf8');
  assert.match(worker, /handleTeamDashboardsApi/); assert.match(worker, /teamDashboards:teamDashboardsMeta\(user\)/);
  if (existsSync(new URL('../src/ui.js', import.meta.url))) { const built = readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8'); assert.doesNotMatch(built, /__TEAM_DASHBOARDS_UI_(?:CODE|STYLES)__/); assert.match(built, /renderTeamDashboards/); }
});

const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function uiSandbox({ meta = { teamDashboards: { canRead: true }, oversight: { canViewTeam: true } }, data, agents }) {
  const page = { innerHTML: '' }, body = { innerHTML: '' }, nav = { innerHTML: '<button type="button" class="nav-item" data-route="overview">Dashboard</button><button type="button" class="nav-item" data-route="oversight/team">My team</button>' };
  const requests = [], listeners = {};
  const context = {
    S: { user: { id: ADMIN.id, role: 'admin' }, meta, request: 0, route: 'teams' },
    $: selector => selector === '#page' ? page : selector === '#tdb-body' ? body : selector === '#primary-nav' ? nav : null, $$: () => [],
    esc: escape, icon: n => `<i data-icon="${n}"></i>`, empty: t => `<div class="empty">${escape(t)}</div>`, errorPanel: m => `<div class="error">${escape(m)}</div>`, companyText: m => m,
    pageHeader: (t, d, a = '') => `<h1>${escape(t)}</h1><p>${escape(d)}</p>${a}`,
    api: async path => { requests.push(path); if (path === '/api/team-dashboards') return data; if (path === '/api/oversight/team') return agents; throw new Error('unexpected ' + path); },
    splitRoute: route => { const [path, query = ''] = String(route).split('?'); return { path, query }; },
    normalizeRoute: route => route, buildNav: () => {}, navigate: () => {}, renderRoute: async () => 'base',
    document: { addEventListener: (type, fn) => { listeners[type] = fn; } },
    globalThis: {}, JSON, Date, Math, Number, String, Set, Map, Promise, Array, Object, URLSearchParams
  };
  vm.createContext(context);
  vm.runInContext(readFileSync(new URL('../src/team-dashboards-ui.js', import.meta.url), 'utf8'), context);
  return { context, page, body, nav, requests, listeners };
}

test('the team dashboards page draws a card per team, opens each team portal and shows agents on request', async t => {
  const f = fixture(t); seed(f);
  const data = await getTeamDashboards(f.env, ADMIN, { now: NOW });
  const agents = { agents: [{ id: SALES_A.id, name: 'Fixture Sales A', leadsOpen: 3, ordersOpen: 0, followups: 2, overdueFollowups: 1, todayActions: 5 }, { id: SHIP_A.id, name: 'Fixture Shipping A', leadsOpen: 0, ordersOpen: 2, followups: 0, todayActions: 1 }] };
  const box = uiSandbox({ data, agents });
  box.context.S.request = 1;
  await box.context.renderRoute();
  assert.deepEqual(box.requests, ['/api/team-dashboards', '/api/oversight/team']);
  assert.match(box.page.innerHTML, /<h1>Team dashboards<\/h1>/);
  for (const label of ['Sales', 'Billing', 'Buying &amp; Shipping', 'Support']) assert.match(box.body.innerHTML, new RegExp('<h2 id="tdb-h-[a-z_]+">' + label + '</h2>'));
  for (const route of ['portal/sales', 'portal/billing', 'portal/shipping', 'portal/support']) assert.match(box.body.innerHTML, new RegExp(`data-route="${route}">[^<]*<i data-icon="arrow"></i>Open as this team`));
  assert.match(box.body.innerHTML, /Unpaid balance<\/dt><dd>\$3,000\.00/); assert.match(box.body.innerHTML, /class="warn"><dt>Open chargebacks/);
  assert.doesNotMatch(box.body.innerHTML, /<table/, 'agent tables stay closed until asked for');
  box.listeners.click({ target: { closest: selector => selector === '[data-tdb-toggle]' ? { dataset: { tdbToggle: 'sales' } } : null } });
  assert.match(box.body.innerHTML, /<th scope="row">Fixture Sales A<\/th><td>3<\/td><td>0<\/td><td>2<small class="tdb-warn"> 1 overdue/);
  assert.doesNotMatch(box.body.innerHTML, /Fixture Shipping A<\/th>/, 'only that team\'s agents are listed');
  box.context.buildNav();
  assert.match(box.nav.innerHTML, /data-route="oversight\/team">My team<\/button><button type="button" class="nav-item" data-route="teams">/, 'the nav item sits after My team');
  assert.equal(box.context.normalizeRoute('team-dashboards'), 'teams');
});

test('accounts without access get no nav item and a plain notice', async () => {
  const box = uiSandbox({ meta: { teamDashboards: { canRead: false } }, data: null, agents: null });
  box.context.buildNav(); assert.doesNotMatch(box.nav.innerHTML, /data-route="teams"/);
  box.context.S.request = 1; await box.context.renderRoute();
  assert.deepEqual(box.requests, []); assert.match(box.page.innerHTML, /for team managers and administrators/);
});

import { getMoneyBoard, getAgentsBoard, weekStart, canSeeMoney } from '../src/team-dashboards.js';
function seedMoney(f) {
  const o = (table, row) => f.insert(f.ops, table, row);
  const today = '2026-12-13T09:00:00.000Z', earlier = '2026-12-09T09:00:00.000Z';
  const sheet = (order_id, created_at, fields) => o('ops_order_worksheets', { order_id, fields_json: JSON.stringify(fields), revision: 1, last_request_id: 'mw-' + order_id, updated_by: ADMIN.id, created_at, updated_at: created_at });
  sheet('m1', today, { selling_price: 250000, yard_price: 150000, yard_shipping: 20000, yard_paid_on: '2026-12-13', charge_status: 'charged' });
  sheet('m2', today, { selling_price: 100000, charge_status: 'payment_link' });
  sheet('m3', earlier, { selling_price: 300000, yard_price: 180000, other_costs: 5000, yard_paid_on: '2026-12-09', charge_status: 'charged' });
  sheet('m4', lastMonth, { selling_price: 999900, yard_price: 1000, yard_paid_on: '2026-11-20', charge_status: 'charged' });
  const step = (record_id, assigned_to) => o('ops_handoff_steps', { id: 'h-' + record_id, module: 'orders', record_id, team: 'sales', position: 1, status: 'done', assigned_to, last_request_id: 'hs-' + record_id, created_at: today, updated_at: today });
  step('m1', SALES_A.id); step('m3', SALES_A.id); step('m2', SALES_MGR.id);
  o('record_state', { module: 'leads', record_id: 'l5', status: 'confirmed', assigned_to: SALES_A.id, updated_at: at });
  o('record_state', { module: 'leads', record_id: 'l1', status: 'in_progress', assigned_to: SALES_A.id, updated_at: at });
  o('ops_order_cases', { id: 'mc1', order_id: 'm1', kind: 'refund', status: 'resolved', issue: 'Fixture', customer_refund_cents: 10000, revision: 1, last_request_id: 'mc-1', opened_by: ADMIN.id, updated_by: ADMIN.id, created_at: today, updated_at: today });
  const stage = (record_id, stg) => o('ops_record_stages', { module: 'orders', record_id, stage: stg, team: 'buying', revision: 1, last_request_id: 'ms-' + record_id, updated_by: ADMIN.id, created_at: today, updated_at: today });
  stage('m1', 'buying'); stage('m2', 'paid');
}

test('the money board totals sold, purchased, profit and after-sale costs for today, this week and this month', async t => {
  const f = fixture(t); seed(f); seedMoney(f);
  const m = await getMoneyBoard(f.env, ADMIN, { now: NOW });
  const by = key => m.periods.find(p => p.key === key);
  assert.equal(weekStart(NOW), '2026-12-06T18:30:00.000Z', 'the week starts on Monday, India time');
  assert.deepEqual([by('today').ordersSold, by('today').sold, by('today').purchased, by('today').knownProfit, by('today').afterSaleCost], [2, 3500, 1700, 800, 100]);
  assert.deepEqual([by('week').ordersSold, by('week').sold, by('week').purchased, by('week').knownProfit], [3, 6500, 3550, 1950]);
  assert.equal(by('month').sold, 6500, 'last month\'s sale stays out of this month');
  assert.equal(m.processing.orders, 6, 'four orders from the team seed plus m1 and m2'); assert.equal(m.processing.value, 3500); assert.equal(m.processing.withoutPrice, 4, 'the seeded orders have no selling price yet');
  assert.deepEqual([m.toProcess.ordersNotCharged, m.toProcess.value], [2, 1000]);
  assert.equal(m.days.length, 14); assert.deepEqual(m.days.at(-1), { date: '2026-12-13', ordersSold: 2, sold: 3500, purchased: 1700 });
  assert.equal(m.days.find(d => d.date === '2026-12-09').purchased, 1850);
  await assert.rejects(getMoneyBoard(f.env, BS_MGR, { now: NOW }), e => e.status === 403);
  assert.equal(canSeeMoney(SALES_MGR), true); assert.equal(canSeeMoney(SALES_A), false);
});

test('the agents board lists every agent with deals, sales, profit and open work, scoped to the viewer\'s teams', async t => {
  const f = fixture(t); seed(f); seedMoney(f);
  const all = await getAgentsBoard(f.env, ADMIN, new URLSearchParams(), { now: NOW });
  assert.equal(all.team, 'all'); assert.ok(all.teams.some(x => x.key === 'all'));
  const a = all.agents.find(x => x.id === SALES_A.id);
  assert.deepEqual([a.dealsMonth, a.salesToday, a.ordersToday, a.salesMonth, a.ordersMonth, a.profitMonth], [1, 2500, 1, 5500, 2, 1950]);
  assert.equal(a.openLeads.find(s => s.key === 'new').count, 1);
  assert.equal(all.agents[0].id, SALES_A.id, 'highest sales first');
  assert.ok(!all.agents.some(x => x.id === GONE.id), 'inactive staff left out');
  const sales = await getAgentsBoard(f.env, SALES_MGR, new URLSearchParams('team=sales'), { now: NOW });
  assert.deepEqual(sales.agents.map(x => x.id), [SALES_A.id], 'a manager sees their team, not themselves');
  await assert.rejects(getAgentsBoard(f.env, SALES_MGR, new URLSearchParams('team=support'), { now: NOW }), e => e.status === 403);
  await assert.rejects(getAgentsBoard(f.env, SALES_A, new URLSearchParams(), { now: NOW }), e => e.status === 403);
  const bs = await getAgentsBoard(f.env, BS_MGR, new URLSearchParams(), { now: NOW });
  assert.equal(bs.team, 'buying'); assert.deepEqual(bs.teams.map(x => x.key), ['buying', 'shipping']);
  assert.doesNotMatch(JSON.stringify([all, bs]), new RegExp(EMAIL.replace('.', '\\.')));
});

test('the Money and Agents tabs draw their boards', async t => {
  const f = fixture(t); seed(f); seedMoney(f);
  const money = await getMoneyBoard(f.env, ADMIN, { now: NOW }), board = await getAgentsBoard(f.env, ADMIN, new URLSearchParams(), { now: NOW });
  const box = uiSandbox({ meta: { teamDashboards: { canRead: true, canSeeMoney: true }, oversight: { canViewTeam: true } }, data: null, agents: null });
  box.context.api = async path => { box.requests.push(path); return path.includes('/money') ? money : board; };
  box.context.S.route = 'teams/money'; box.context.S.request = 1; await box.context.renderRoute();
  assert.deepEqual(box.requests, ['/api/team-dashboards/money']);
  assert.match(box.page.innerHTML, /aria-current="page">Money</);
  assert.match(box.body.innerHTML, /<dt>Sold<\/dt><dd>\$3,500\.00/); assert.match(box.body.innerHTML, /Last 14 days/);
  box.context.S.route = 'teams/agents?team=sales'; await box.context.renderRoute();
  assert.equal(box.requests.at(-1), '/api/team-dashboards/agents?team=sales');
  assert.match(box.body.innerHTML, /data-tdb-agent="td-sales-a"[^>]*>Fixture Sales A<\/button>/);
  box.listeners.click({ target: { closest: s => s === '[data-tdb-agent]' ? { dataset: { tdbAgent: SALES_A.id } } : null } });
  assert.match(box.body.innerHTML, /orders sold this month/);
  const noMoney = uiSandbox({ meta: { teamDashboards: { canRead: false, canSeeMoney: false }, oversight: { canViewTeam: true } }, data: null, agents: null });
  noMoney.context.S.route = 'teams/money'; noMoney.context.S.request = 1; await noMoney.context.renderRoute();
  assert.deepEqual(noMoney.requests, []); assert.match(noMoney.page.innerHTML, /for administrators and managers/); assert.doesNotMatch(noMoney.page.innerHTML, /data-route="teams\/money"/, 'no Money tab without access');
});

import { withMemberAccess } from '../src/team-controls.js';
test('the access lookup fails closed: a read error keeps an agent Limited, only a missing table means All', async () => {
  const agent = { id: 'td-x', role: 'sales', is_active: 1 };
  const failing = message => ({ OPS: { prepare: () => ({ bind: () => ({ all: async () => { throw new Error(message); } }) }) } });
  assert.equal((await withMemberAccess(failing('D1_ERROR: network connection lost'), agent).loadAccess()).accessLevel, 'limited');
  assert.equal((await withMemberAccess(failing('no such table: ops_member_access'), agent).loadAccess()).accessLevel, 'all');
  const saved = { OPS: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [{ access_level: 'all', assistant_enabled: 0 }] }) }) }) } };
  assert.deepEqual(await withMemberAccess(saved, agent).loadAccess(), { accessLevel: 'all', assistantEnabled: false });
});
