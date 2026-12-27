import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import { UI_HTML } from '../src/ui.js';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const source = read('src/logistics-ui.js');
const css = read('src/logistics-ui.css');
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const META = {
  canRead: true, canEdit: true, canSeeTracking: true, canManageSuppliers: true, canSeeSuppliers: true, isManager: true, teams: ['shipping'],
  statuses: [{ key: 'awaiting_pickup', label: 'Awaiting pickup' }, { key: 'in_transit', label: 'In transit' }, { key: 'delivered', label: 'Delivered' }, { key: 'exception', label: 'Exception' }],
  freightQuote: [{ key: 'not_requested', label: 'Not requested' }, { key: 'approved', label: 'Approved' }], insurance: [{ key: 'pending', label: 'Pending' }, { key: 'recorded', label: 'Recorded' }],
  claim: [{ key: 'not_opened', label: 'Not opened' }, { key: 'damage_found', label: 'Damage found' }, { key: 'evidence_collection', label: 'Evidence collection' }, { key: 'submitted', label: 'Submitted' }, { key: 'under_review', label: 'Under review' }, { key: 'approved', label: 'Approved' }, { key: 'rejected', label: 'Rejected' }, { key: 'closed', label: 'Closed' }],
  specialties: [{ key: 'engine_assemblies', label: 'Engine assemblies' }], supplierStatuses: [{ key: 'active', label: 'Active' }]
};
function shipment(overrides = {}) {
  return { id: 'ship-1', reference: 'SHP-0000ABCD', orderId: 'order-1', orderNumber: 'DEMO-101', status: 'in_transit', statusLabel: 'In transit', eta: '2027-01-15', revision: 4, updatedAt: '2026-12-01T10:00:00Z', summary: false,
    partDescription: 'Example <img src=x onerror=alert(1)> engine', supplierId: 'sup-1', supplierName: 'Example "Yard"', pickupLocation: 'Example pickup', destination: 'Example destination', carrier: 'Example Freight',
    trackingPresent: true, tracking: 'TRK-FIXTURE-1', freightQuote: 'approved', freightQuoteLabel: 'Approved', insurance: 'pending', insuranceLabel: 'Pending', claim: 'not_opened', claimLabel: 'Not opened',
    notes: 'Fixture </textarea><script>x</script>', podReference: '', coordinatorId: 'ship-a', coordinatorName: 'Fixture Shipping A', deliveredAt: null,
    tasks: [{ key: 'supplier_release', label: 'Supplier release confirmed', done: true, completedName: 'Fixture <Agent>', completedAt: '2026-12-01T09:00:00Z' }, { key: 'quality_checked', label: 'Part quality checked', done: false }], openTasks: 1, ...overrides };
}
function overview(overrides = {}) {
  return { ready: true, scope: 'all', meta: META, metrics: { total: 2, inTransit: 1, exceptions: 1, openTasks: 1, openClaims: 1 },
    shipments: [shipment(), shipment({ id: 'ship-2', reference: 'SHP-0000BEEF', status: 'exception', statusLabel: 'Exception', claim: 'submitted', claimLabel: 'Submitted', orderId: 'order-2', orderNumber: 'DEMO-102', eta: '2020-01-01' })],
    suppliers: [{ id: 'sup-1', name: 'Example <b>Yard</b>', region: 'Midwest', specialties: ['engine_assemblies'], specialtyLabels: ['Engine assemblies'], status: 'active', statusLabel: 'Active', hasContact: true, linkedToSource: true, revision: 1, sourceSupplierId: 'src-1' }],
    workload: [{ coordinatorId: 'ship-a', coordinatorName: 'Fixture <Shipping>', open: 2, exceptions: 1, openTasks: 1 }], coordinators: [{ id: 'ship-a', name: 'Fixture Shipping A' }], ...overrides };
}

function element(key) { return { key, innerHTML: '', textContent: '', dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, removeAttribute() {}, querySelector: () => null, querySelectorAll: () => [] }; }
function sandbox({ data = overview(), orderData = null } = {}) {
  const nodes = new Map(), calls = [], toasts = [], drawers = [], listeners = {}, timers = [], base = { normalize: [], nav: 0, navigate: [], render: 0 };
  const $ = selector => { if (!nodes.has(selector)) nodes.set(selector, element(selector)); return nodes.get(selector); };
  const context = {
    console, URL, URLSearchParams, Date, Map, Set, JSON, Promise, crypto: { randomUUID },
    setTimeout: fn => { timers.push(fn); return timers.length; },
    S: { user: { id: 'ship-a', role: 'staff', name: 'Fixture Shipping A' }, request: 0, route: 'logistics/shipments', drawer: null },
    document: { addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); }, querySelectorAll: () => [] },
    $, $$: () => [], esc: escape, human: v => String(v).replace(/_/g, ' '), icon: name => `<i data-icon="${name}"></i>`,
    empty: (title, description) => `<div class="empty"><h3>${escape(title)}</h3><p>${escape(description)}</p></div>`,
    pageHeader: (title, description, actions = '', eyebrow = '') => `<header><small>${escape(eyebrow)}</small><h1>${escape(title)}</h1><p>${escape(description)}</p>${actions}</header>`,
    errorPanel: message => `<div class="table-error">${escape(message)}</div>`, companyText: v => v,
    toast: (message, error) => toasts.push([message, !!error]), drawDrawer: (body, title) => drawers.push({ body, title }), closeDrawer() {},
    api: async (path, options = {}) => { calls.push([path, options]); if (path.startsWith('/api/logistics/orders/')) return orderData; return data; },
    splitRoute: route => { const raw = String(route || '').replace(/^#\//, ''); const q = raw.indexOf('?'); return { path: q < 0 ? raw : raw.slice(0, q), query: q < 0 ? '' : raw.slice(q + 1) }; },
    normalizeRoute: route => { base.normalize.push(route); return 'missing'; },
    buildNav: () => { base.nav++; $('#primary-nav').innerHTML = '<button type="button" class="nav-item" data-route="overview">Dashboard</button><button type="button" class="nav-item" data-route="collaboration/queues">Buying &amp; Support</button><button type="button" class="nav-item" data-route="knowledge/all">Knowledge</button>'; },
    navigate: route => { base.navigate.push(route); },
    renderRoute: async () => { base.render++; },
  };
  vm.createContext(context);
  vm.runInContext(source + '\n;globalThis.out={LGC,lgcDraw,lgcOpenEditor,lgcFormChanges,lgcShipmentTable,lgcClaimSteps,logisticsPortalCard,lgcPortalBody,renderLogisticsWorkspace,pauseLogisticsView,normalizeRoute,buildNav,navigate,renderRoute};', context);
  return { ui: context.out, context, nodes, $, calls, toasts, drawers, listeners, timers, base };
}

test('template, build, packaging, worker and record pop-up hooks are present and minimal', () => {
  const html = read('src/ui.html'), build = read('scripts/build.mjs'), pack = read('scripts/package-upload.mjs'), worker = read('src/worker.js'), portal = read('src/record-portal-ui.js');
  assert.ok(html.indexOf('__RECORD_PORTAL_UI_STYLES__') < html.indexOf('__LOGISTICS_UI_STYLES__') && html.indexOf('__LOGISTICS_UI_STYLES__') < html.indexOf('__THEME_UI_STYLES__'));
  assert.ok(html.indexOf('__RECORD_PORTAL_UI_CODE__') < html.indexOf('__LOGISTICS_UI_CODE__') && html.indexOf('__LOGISTICS_UI_CODE__') < html.indexOf('__THEME_UI_CODE__'));
  assert.match(build, /\['logistics','LOGISTICS'\]/);assert.match(build, /\|LOGISTICS\|/);assert.ok(build.includes('|PIPELINE|OVERSIGHT)_UI_'));
  for (const name of ["'logistics.js'", "'src/logistics-ui.js'", "'src/logistics-ui.css'", "'logistics-schema.sql'"]) assert.ok(pack.includes(name), name);
  assert.match(worker, /import \{ handleLogisticsApi \} from '\.\/logistics\.js';/);
  assert.equal(worker.match(/handleLogisticsApi\(/g).length, 1);
  assert.match(worker, /path\.startsWith\('\/api\/logistics\/'\)/);
  assert.match(portal, /module==='orders'&&typeof logisticsPortalCard==='function'\?logisticsPortalCard\(row\):''/);
  assert.ok(UI_HTML.includes(source), 'built shell embeds the logistics module byte-for-byte');
  assert.equal(UI_HTML.indexOf(source), UI_HTML.lastIndexOf(source));
  assert.ok(UI_HTML.includes(css));
  assert.doesNotMatch(UI_HTML, /__LOGISTICS_UI_(?:CODE|STYLES)__/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|<\/script/i);
});

test('router wrappers add logistics routes and navigation and delegate everything else', async () => {
  const { ui, base, $, calls } = sandbox();
  assert.equal(ui.normalizeRoute('#/logistics/tasks'), 'logistics/tasks');
  assert.equal(ui.normalizeRoute('logistics'), 'logistics/shipments');
  assert.equal(ui.normalizeRoute('logistics/shipments?shipment=ship-1'), 'logistics/shipments?shipment=ship-1');
  assert.equal(ui.normalizeRoute('logistics/secret'), 'missing');
  assert.equal(ui.normalizeRoute('overview'), 'missing');assert.deepEqual(base.normalize, ['logistics/secret', 'overview']);
  ui.buildNav();
  const nav = $('#primary-nav').innerHTML;
  assert.equal(base.nav, 1);
  assert.ok(nav.indexOf('collaboration/queues') < nav.indexOf('logistics/shipments') && nav.indexOf('logistics/shipments') < nav.indexOf('knowledge/all'));
  ui.buildNav();assert.equal($('#primary-nav').innerHTML.match(/logistics\/shipments/g).length, 1);
  await ui.renderRoute();
  assert.equal(base.render, 0);assert.deepEqual(calls.map(c => c[0]), ['/api/logistics/overview?scope=all']);
  assert.match($('#page').innerHTML, /Logistics Control Center/);
  // Leaving logistics delegates to the shell renderer.
  const { context } = sandbox();
  context.S.route = 'overview';await context.out.renderRoute();
  assert.equal(context.out.LGC.epoch, 1);
});

test('editor view renders metrics, chips, escaped rows, tracking and tabs for a shipping manager', async () => {
  const { ui, $, context } = sandbox();
  await ui.renderLogisticsWorkspace({ view: 'shipments', params: new URLSearchParams(), requestId: context.S.request });
  const page = $('#page').innerHTML;
  for (const label of ['Total shipments', 'In transit', 'Exceptions', 'Outstanding tasks', 'Outstanding tasks', 'Suppliers', 'Claims progress', 'Logistics manager', 'New shipment']) assert.ok(page.includes(label), label);
  assert.ok(page.includes('SHP-0000ABCD'));assert.ok(page.includes('TRK-FIXTURE-1'));
  assert.ok(!page.includes('<img src=x'));assert.ok(page.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(page.includes('Example &quot;Yard&quot;'));
  assert.match(page, /data-lgc="filter" data-key="exception"/);
  assert.match(page, /overdue/, 'past ETA on an open shipment is flagged');
  assert.match(page, /Claim: Submitted/);
  ui.LGC.filter = 'exception';ui.lgcDraw();
  assert.ok(!$('#page').innerHTML.includes('SHP-0000ABCD'));assert.ok($('#page').innerHTML.includes('SHP-0000BEEF'));
  ui.LGC.filter = 'all';ui.LGC.search = 'demo-101';
  assert.ok(ui.lgcShipmentTable(ui.LGC.data.shipments.filter(item => item.orderNumber === 'DEMO-101')).includes('SHP-0000ABCD'));
});

test('sales and support see a read-only status and ETA summary only', async () => {
  const summary = { id: 'ship-1', reference: 'SHP-0000ABCD', orderId: 'order-1', orderNumber: 'DEMO-101', status: 'in_transit', statusLabel: 'In transit', eta: '2027-01-15', revision: 2, updatedAt: 't', summary: true };
  const { ui, $, context } = sandbox({ data: overview({ meta: { ...META, canEdit: false, canSeeTracking: false, canManageSuppliers: false, canSeeSuppliers: false, isManager: false }, shipments: [summary], suppliers: [], workload: null, coordinators: [], metrics: { total: 1, inTransit: 1, exceptions: 0, openTasks: null } }) });
  context.S.user = { id: 'sales-a', role: 'sales', name: 'Fixture Sales' };
  await ui.renderLogisticsWorkspace({ view: 'shipments', params: new URLSearchParams(), requestId: context.S.request });
  const page = $('#page').innerHTML;
  assert.match(page, /You can see each shipment&#39;s status and ETA|You can see each shipment's status and ETA/);
  assert.ok(page.includes('SHP-0000ABCD'));assert.ok(page.includes('Jan'));
  for (const hidden of ['Carrier / tracking', 'New shipment', 'Outstanding tasks', 'data-route="logistics/suppliers"', 'data-route="logistics/manager"', 'data-lgc="open"']) assert.ok(!page.includes(hidden), hidden);
  ui.lgcOpenEditor('ship-1');assert.equal(context.S.drawer, null, 'summary rows never open the editor');
  await ui.renderLogisticsWorkspace({ view: 'manager', params: new URLSearchParams(), requestId: context.S.request });
  assert.match($('#page').innerHTML, /Not available for your role/);
});

test('editor drawer escapes values, masks tracking for buying and only sends changed fields', async () => {
  const { ui, drawers, context } = sandbox();
  await ui.renderLogisticsWorkspace({ view: 'shipments', params: new URLSearchParams('shipment=ship-1'), requestId: context.S.request });
  assert.equal(drawers.length, 1, 'the shipment query parameter opens the editor');
  const body = drawers[0].body;
  assert.ok(body.includes('name="tracking"'));assert.ok(body.includes('Fixture &lt;/textarea&gt;&lt;script&gt;x&lt;/script&gt;'));assert.ok(!body.includes('<script>'));
  assert.ok(body.includes('Fixture &lt;Agent&gt;'));assert.match(body, /records\/orders\?recordId=order-1/);
  ui.LGC.data.meta = { ...META, canSeeTracking: false };
  ui.lgcOpenEditor('ship-1');
  const masked = drawers[1].body;
  assert.ok(!masked.includes('name="tracking"'));assert.ok(!masked.includes('TRK-FIXTURE-1'));assert.match(masked, /On file\. Visible to the Shipping team/);
  const values = new Map([['partDescription', shipment().partDescription], ['status', 'delivered'], ['carrier', 'Example Freight '], ['notes', shipment().notes], ['eta', '2027-01-16']]);
  context.FormData = class { constructor() {} has(k) { return values.has(k); } get(k) { return values.get(k); } };
  vm.runInContext('globalThis.changes=lgcFormChanges({},LGC.data.shipments[0]);', context);
  assert.deepEqual(JSON.parse(JSON.stringify(context.changes)), { status: 'delivered', eta: '2027-01-16' });
});

test('tasks, suppliers, claims and manager views render with escaping', async () => {
  const { ui, $, context } = sandbox();
  await ui.renderLogisticsWorkspace({ view: 'tasks', params: new URLSearchParams(), requestId: context.S.request });
  assert.match($('#page').innerHTML, /data-lgc="task" data-id="ship-1" data-task="quality_checked" data-done="1"/);
  assert.match($('#page').innerHTML, /1 of 2 open/);
  await ui.renderLogisticsWorkspace({ view: 'suppliers', params: new URLSearchParams(), requestId: context.S.request });
  assert.ok($('#page').innerHTML.includes('Example &lt;b&gt;Yard&lt;/b&gt;'));assert.match($('#page').innerHTML, /Linked to supplier record/);assert.match($('#page').innerHTML, /Add supplier/);
  await ui.renderLogisticsWorkspace({ view: 'claims', params: new URLSearchParams(), requestId: context.S.request });
  assert.ok($('#page').innerHTML.includes('SHP-0000BEEF'));assert.ok(!$('#page').innerHTML.includes('SHP-0000ABCD'));
  const steps = ui.lgcClaimSteps('under_review');
  assert.equal(steps.match(/is-done/g).length, 3);assert.equal(steps.match(/is-now/g).length, 1);
  assert.match(ui.lgcClaimSteps('rejected'), /is-bad is-now|is-now is-bad/);
  await ui.renderLogisticsWorkspace({ view: 'manager', params: new URLSearchParams(), requestId: context.S.request });
  assert.ok($('#page').innerHTML.includes('Fixture &lt;Shipping&gt;'));assert.match($('#page').innerHTML, /Needs attention/);
});

test('missing storage shows the not-set-up state instead of an error', async () => {
  const { ui, $, context } = sandbox({ data: { ready: false, message: 'Logistics storage is not set up yet. An administrator must apply logistics-schema.sql to the operations database.', meta: META, shipments: [], suppliers: [] } });
  await ui.renderLogisticsWorkspace({ view: 'shipments', params: new URLSearchParams(), requestId: context.S.request });
  assert.match($('#page').innerHTML, /Logistics storage is not set up yet/);assert.match($('#page').innerHTML, /Logistics is not set up yet/);
  assert.ok(!$('#page').innerHTML.includes('table-error'));
});

test('record pop-up card loads the order shipment and offers create or open by role', async () => {
  const { ui, calls, timers, context } = sandbox({ orderData: { ready: true, meta: META, orderId: 'order-1', shipment: null, canCreate: true } });
  const card = ui.logisticsPortalCard({ id: 'order-"1"' });
  assert.match(card, /data-lgc-order="order-&quot;1&quot;"/);assert.match(card, /Checking shipment/);
  assert.equal(timers.length, 1);await timers[0]();
  assert.deepEqual(calls.map(c => c[0]), ['/api/logistics/orders/order-%221%22']);
  assert.match(ui.lgcPortalBody(ui.LGC.portal.get('order-"1"').data), /data-lgc="portal-create" data-order="order-1"/);
  assert.equal(ui.logisticsPortalCard({ id: 'order-"1"' }).includes('Create shipment'), true, 'a fresh cached result renders without another request');
  assert.equal(timers.length, 1);
  const summary = ui.lgcPortalBody({ ready: true, meta: { canEdit: false }, shipment: { reference: 'SHP-1', status: 'in_transit', statusLabel: 'In <transit>', eta: '2027-01-15', summary: true }, canCreate: false });
  assert.ok(summary.includes('In &lt;transit&gt;'));assert.ok(!summary.includes('Open shipment'));assert.ok(!summary.includes('Create shipment'));
  const editor = ui.lgcPortalBody({ ready: true, meta: { canEdit: true }, shipment: shipment(), canCreate: false });
  assert.match(editor, /data-lgc="portal-open" data-id="ship-1"/);
  assert.match(ui.lgcPortalBody({ ready: false }), /not set up yet/);
  context.S.user = null;assert.equal(ui.logisticsPortalCard({ id: 'order-2' }), '');
  assert.equal(ui.logisticsPortalCard(null), '');
});

test('styles use the steel theme with fallbacks, stay mobile friendly and respect paused or reduced motion', () => {
  assert.match(css, /var\(--steel-frame,/);assert.match(css, /var\(--steel-dark,/);
  assert.match(css, /@media \(max-width:700px\)/);
  assert.match(css, /\[data-motion="paused"\] \.lgc-chip/);
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)/);
  assert.doesNotMatch(css, /<\/style/i);
});

test('a second write while one is saving is refused out loud, and a conflict only redraws while logistics is on screen', async () => {
  const box = sandbox(), send = vm.runInContext('lgcSend', box.context);
  box.ui.LGC.busy = true;
  assert.equal(await send('/api/logistics/shipments', { action: 'update' }), null);
  assert.equal(box.calls.length, 0, 'nothing is sent while another change is saving');
  assert.deepEqual(box.toasts.at(-1), ['Another logistics change is still saving. Try again in a moment.', true]);
  box.ui.LGC.busy = false;
  box.context.api = async path => { box.calls.push([path]); if (path === '/api/logistics/shipments') throw new Error('This shipment changed. Reload and try again.'); return overview(); };
  box.context.S.route = 'records/orders';
  box.$('#page').innerHTML = 'ORDERS PAGE';
  assert.equal(await send('/api/logistics/shipments', { action: 'update' }), null);
  assert.deepEqual(box.calls.map(([path]) => path), ['/api/logistics/shipments'], 'no reload once the user has left logistics');
  assert.equal(box.$('#page').innerHTML, 'ORDERS PAGE', 'the other page is not painted over');
  box.context.S.route = 'logistics/shipments';
  await send('/api/logistics/shipments', { action: 'update' });
  assert.ok(box.calls.some(([path]) => path.startsWith('/api/logistics/overview')), 'on the logistics page the latest shipments are reloaded');
  assert.notEqual(box.$('#page').innerHTML, 'ORDERS PAGE');
  assert.equal(box.ui.LGC.busy, false);
});

test('ticking a task keeps the unsaved edits in the open shipment form', async () => {
  const box = sandbox(), toggle = vm.runInContext('lgcToggleTask', box.context);
  await box.ui.renderLogisticsWorkspace({ view: 'shipments', params: new URLSearchParams(), requestId: 0 });
  const item = box.ui.LGC.data.shipments[0];
  box.context.S.drawer = { type: 'logistics', id: item.id };
  const fields = { notes: { name: 'notes', value: 'UNSAVED NOTE' }, carrier: { name: 'carrier', value: item.carrier || '' } };
  const form = { dataset: { id: item.id }, closest: () => ({ contains: () => false }), elements: { namedItem: name => fields[name] || null } };
  const restored = [];
  box.context.document.querySelector = selector => selector === '.drawer form[data-lgc-form="shipment"]' ? form : null;
  box.context.FormData = class { constructor() { this.map = new Map(Object.values(fields).map(f => [f.name, f.value])); } has(k) { return this.map.has(k); } get(k) { return this.map.get(k); } };
  box.context.lgcRefreshEditor = () => { fields.notes.value = item.notes || ''; restored.push('redrawn'); };
  vm.runInContext('lgcRefreshEditor=globalThis.lgcRefreshEditor', box.context);
  box.context.api = async path => path.startsWith('/api/logistics/overview') ? overview() : { shipment: { ...item, revision: item.revision + 1 } };
  await toggle({ dataset: { id: item.id, task: 'pickup_scheduled', done: '1' }, disabled: false });
  assert.deepEqual(restored, ['redrawn'], 'the editor was redrawn with the new task list');
  assert.equal(fields.notes.value, 'UNSAVED NOTE', 'the typed note survives the redraw');
});
