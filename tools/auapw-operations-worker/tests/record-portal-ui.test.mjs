import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const source = read('src/record-portal-ui.js');
const css = read('src/record-portal-ui.css');
const pipeline = read('src/pipeline-ui.js');
const template = read('src/ui.html');
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function view(overrides = {}) {
  return {
    module: 'orders', id: 'order-1', ownerTeam: 'support', ownerTeamLabel: 'Support',
    stage: { key: 'paid', label: 'Paid', team: 'support', revision: 2, derived: false },
    stages: [{ key: 'paid', label: 'Paid', team: 'support', allowed: true }, { key: 'support_confirming', label: 'Support confirming', team: 'support', allowed: true }, { key: 'buying', label: 'Buying', team: 'buying', allowed: false }],
    assignment: { teamLabel: 'Support', presenceReady: true, owner: null, members: [] },
    chain: { started: true, active: 'support', steps: [{ team: 'sales', teamLabel: 'Sales', status: 'done' }, { team: 'support', teamLabel: 'Support', status: 'assigned', assignedName: 'Fixture <Support>' }, { team: 'buying', teamLabel: 'Buying', status: 'waiting' }, { team: 'shipping', teamLabel: 'Shipping', status: 'waiting' }] },
    permissions: { canAct: true, canAdvance: true, canReassign: false, isManager: false },
    tags: { revision: 1, selected: ['tracking_added'], options: [{ key: 'tracking_added', label: 'Tracking added' }, { key: 'quote_sent', label: 'Quote sent' }] },
    suggestion: { notice: 'AI suggestion — review before using', missing: ['No tracking number'], nextAction: { text: 'Confirm the address', source: 'rules' }, draft: { text: 'Thanks for your order', source: 'template' }, priceHint: null, ai: { status: 'queued', jobId: 'job-1' } },
    ...overrides
  };
}

function element(tag = 'div') {
  const el = { tagName: tag.toUpperCase(), innerHTML: '', textContent: '', className: '', children: [], listeners: {}, dataset: {}, attributes: {}, style: {}, focused: 0,
    addEventListener(type, fn) { (el.listeners[type] ||= []).push(fn); }, setAttribute(k, v) { el.attributes[k] = v; }, append(...nodes) { el.children.push(...nodes); },
    remove() { el.removed = true; }, focus() { el.focused++; }, contains: () => false, querySelector: () => element(), closest: () => null };
  return el;
}

function sandbox({ record, drawer = true, active = null, hidden = false, modal = 0, muted = false, pref = null } = {}) {
  const requests = [], toasts = [], opened = [], store = new Map(pref ? [['auapw.recordPortal.autoOpen', pref]] : []);
  const host = element(), modalHost = element(), toastHost = element();
  modalHost.children.length = modal;
  const row = record || { id: 'order-1', customer_name: 'Sample <Customer>', email: 'sample@example.invalid', order_number: 'AU-100', total_cents: 285000, subtotal_cents: 280000, currency: 'USD', payment_status: 'paid', status: 'paid', tracking_number: 'TRACK-SECRET-1', tracking_carrier: 'UPS', ship_city: 'Sampletown' };
  const state = { type: 'record', module: 'orders', id: 'order-1', tab: 'overview', viewId: 'view-1', openRecorded: true, data: { record: row, activity: [], related: [] } };
  const docListeners = {};
  const document = { hidden, activeElement: active, body: { style: {} }, addEventListener: (type, fn) => { (docListeners[type] ||= []).push(fn); },
    querySelector: selector => ({ '#drawer-host': host, '#modal-host': modalHost, '#toasts': toastHost })[selector] || null, createElement: tag => element(tag) };
  const context = {
    S: { user: { id: 'agent-1', role: 'sales' }, drawer: drawer ? state : null }, document, renders: 0,
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
    esc: escape, human: v => String(v).replace(/_/g, ' '), icon: n => `<i data-icon="${n}"></i>`, empty: t => `<div class="empty">${escape(t)}</div>`,
    badge: v => `<span class="badge">${escape(v)}</span>`, cell: (r, c) => escape(r[c.key]), timeline: rows => `<ol>${rows.length}</ol>`,
    recordTitle: r => r.customer_name || r.name || r.id, relatedHTML: () => '<section class="related"></section>', recordTabList: () => [['overview', 'Overview'], ['ai', 'AUAPW assistant']],
    toast: (m, e) => toasts.push({ m, e: !!e }), closeDrawer: () => { context.closed = true; }, openRecord: (module, id) => { opened.push([module, id]); },
    oversightMuted: () => muted, renderRecordDrawer() { context.renders++; context.recordPortalRender(context.S.drawer); },
    api: async (path, options = {}) => { requests.push({ path, ...options }); if (context.failApi) throw new Error('offline'); return { ok: true }; },
    setTimeout: () => 0, clearTimeout: () => {}, crypto: { randomUUID: () => '11111111-1111-4111-8111-111111111111' },
    Intl, JSON, Date, Math, Number, String, Set, Map, Promise, Array, Object, URLSearchParams, encodeURIComponent, RegExp
  };
  vm.createContext(context);
  vm.runInContext(pipeline, context);
  vm.runInContext(source, context);
  return { context, state, host, requests, toasts, opened, store, toastHost, docListeners };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('the template, build and package embed the record portal between the pipeline and theme layers', () => {
  assert.doesNotMatch(source, /<\/script/i); assert.doesNotMatch(css, /<\/style/i);
  for (const name of ['__RECORD_PORTAL_UI_STYLES__', '__RECORD_PORTAL_UI_CODE__']) assert.equal(template.split(name).length, 2, name);
  assert.ok(template.indexOf('__PIPELINE_UI_STYLES__') < template.indexOf('__RECORD_PORTAL_UI_STYLES__') && template.indexOf('__RECORD_PORTAL_UI_STYLES__') < template.indexOf('__THEME_UI_STYLES__'), 'portal styles sit before the theme layer');
  assert.ok(template.indexOf('__PIPELINE_UI_CODE__') < template.indexOf('__RECORD_PORTAL_UI_CODE__') && template.indexOf('__RECORD_PORTAL_UI_CODE__') < template.indexOf('__THEME_UI_CODE__'));
  assert.match(template, /recordPortalRender\(state\)\)return;/); assert.match(template, /recordPortalLoading\(S\.drawer\)/); assert.match(template, /recordPortalBackButton\(state\)/);
  assert.match(read('src/oversight-ui.js'), /recordPortalAlerts\(fresh\)/);
  const build = read('scripts/build.mjs');
  assert.match(build, /\['record-portal','RECORD_PORTAL'\]/); assert.match(build, /RECORD_PORTAL\|/); assert.match(build, /\|PIPELINE\|OVERSIGHT\)_UI_/);
  const pack = read('scripts/package-upload.mjs');
  for (const name of ["'src/record-portal-ui.js'", "'src/record-portal-ui.css'"]) assert.ok(pack.includes(name), name);
  if (existsSync(new URL('../src/ui.js', import.meta.url))) { const built = read('src/ui.js'); assert.doesNotMatch(built, /__RECORD_PORTAL_UI_(?:CODE|STYLES)__/); assert.match(built, /function recordPortalRender\(/); assert.match(built, /\.drawer\.record-portal/); }
  assert.doesNotMatch(source, /\bfetch\(|console\./, 'requests go through api() and nothing is logged to the console');
});

test('the pop-up shows the hero card, four portals on one page and the assistant panel, with escaping and accessible tabs', () => {
  const { context, state, host } = sandbox();
  state.pipeline = { view: view(), loading: false };
  assert.equal(context.recordPortalRender(state), true);
  const html = host.innerHTML;
  assert.match(html, /role="dialog" aria-modal="true" aria-labelledby="rport-title"/);
  assert.match(html, /<h2 id="rport-title">Sample &lt;Customer&gt;<\/h2>/); assert.doesNotMatch(html, /<Customer>/);
  assert.match(html, /\$2,850\.00/, 'order total in the hero');
  const tabs = [...html.matchAll(/role="tab" id="rport-tab-(\w+)"[^>]*aria-selected="(\w+)"/g)].map(m => [m[1], m[2]]);
  assert.deepEqual(tabs, [['sales', 'false'], ['invoice', 'false'], ['customer', 'true'], ['fulfilment', 'false']], 'support-owned order opens on Customer & support');
  for (const label of ['Sales agent', 'Invoice', 'Customer &amp; support', 'Buying &amp; shipping']) assert.ok(html.includes(label), label);
  assert.match(html, /role="tabpanel" aria-labelledby="rport-tab-customer"/);
  assert.match(html, /class="rport-ai"/); assert.match(html, /AI suggestion — review before using/);
  assert.match(html, /data-rport-action="full"/, 'the full record stays reachable');
  assert.match(html, /Fixture &lt;Support&gt;/); assert.match(html, /data-pipeline-action="advance"/);
  assert.match(html, /class="rport-chip is-stage">Paid</); assert.match(html, /rport-art is-part/);
});

test('each portal shows its own data; invoice stays read-only and tracking numbers are never shown', () => {
  const { context, state, host } = sandbox();
  state.pipeline = { view: view(), loading: false };
  const render = portal => { state.portal = portal; state.portalChosen = true; context.recordPortalRender(state); return host.innerHTML; };
  const sales = render('sales'); assert.match(sales, /class="pipe-stages"/); assert.match(sales, /Assigned to/);
  const invoice = render('invoice'); assert.match(invoice, /Invoice and payment/); assert.match(invoice, /\$2,800\.00/); assert.match(invoice, /not changed here/);
  assert.doesNotMatch(invoice, /data-pipeline-action="(?:stage|confirm)"|<form|payment_status"\s*value/, 'no payment writes');
  const customer = render('customer'); assert.match(customer, /sample@example\.invalid/); assert.match(customer, /Support step/);
  const fulfil = render('fulfilment'); assert.match(fulfil, /Tracking added/); assert.match(fulfil, /No tracking number/); assert.match(fulfil, /UPS/);
  for (const html of [sales, invoice, customer, fulfil]) assert.doesNotMatch(html, /TRACK-SECRET-1/);
  state.module = 'leads'; state.data.record = { id: 'lead-1', name: 'Lead Sample', part_description: 'Automatic transmission', year: '2014', make: 'Ford', model: 'F-150' };
  state.pipeline.view = view({ module: 'leads', ownerTeam: 'sales', ownerTeamLabel: 'Sales', chain: { started: false, active: null, steps: [] }, tags: { revision: 1, selected: [], options: [] } });
  const lead = render('fulfilment'); assert.match(lead, /begin after the lead is won/); assert.match(lead, /rport-art is-transmission/); assert.match(lead, /Automatic transmission for 2014 Ford F-150/);
  assert.match(render('invoice'), /invoice is created when this lead becomes a paid order/);
});

test('other modules and the full-record mode keep the classic record panel', () => {
  const { context, state } = sandbox();
  assert.equal(context.recordPortalRender({ ...state, module: 'tickets' }), false);
  state.portal = 'full'; assert.equal(context.recordPortalRender(state), false);
  assert.match(context.recordPortalBackButton(state), /data-rport-action="portals"/);
  state.portal = 'sales'; assert.equal(context.recordPortalBackButton(state), '');
  assert.equal(context.recordPortalLoading({ type: 'record', module: 'parts', id: 'p1' }), false);
});

test('portal switches record one activity event per portal per view, only once the record is shown', async () => {
  const { context, state, requests } = sandbox();
  state.pipeline = { loading: true };
  context.recordPortalRender(state); await tick();
  assert.equal(requests.length, 0, 'nothing is recorded while the record is still loading');
  state.pipeline = { view: view(), loading: false };
  context.recordPortalRender(state); context.recordPortalRender(state); await tick();
  context.recordPortalSelect('invoice'); context.recordPortalSelect('customer'); await tick();
  const bodies = requests.map(r => { assert.equal(r.path, '/api/activity'); assert.equal(r.method, 'POST'); return JSON.parse(JSON.stringify(r.body)); });
  assert.deepEqual(bodies.map(b => b.portal), ['customer', 'invoice']);
  for (const body of bodies) assert.deepEqual(Object.keys(body).sort(), ['action', 'module', 'portal', 'recordId', 'viewId'], 'only identifiers are sent');
  assert.ok(!JSON.stringify(bodies).includes('example.invalid'));
  context.recordPortalSelect('not-a-portal'); await tick(); assert.equal(requests.length, 2);
  const failing = sandbox(); failing.state.pipeline = { view: view(), loading: false }; failing.context.failApi = true;
  failing.context.recordPortalRender(failing.state); await tick(); await tick();
  assert.equal(failing.state.portalLogged.size, 0, 'a failed write can be retried');
  const untracked = sandbox(); delete untracked.state.viewId; untracked.state.pipeline = { view: view(), loading: false };
  untracked.context.recordPortalRender(untracked.state); await tick(); assert.equal(untracked.requests.length, 0);
});

test('new lead and order alerts open the pop-up only when nothing would be interrupted; otherwise they offer it', () => {
  const lead = { key: 'lead:9', kind: 'lead', module: 'leads', recordId: '9', title: 'New lead #9' };
  const idle = sandbox({ drawer: false });
  assert.equal(idle.context.recordPortalAlerts([{ key: 'message:1', kind: 'message', module: 'leads', recordId: '1' }]), null, 'messages are left to the alert toasts');
  assert.equal(idle.context.recordPortalAlerts([lead]), 'lead:9'); assert.deepEqual(idle.opened, [['leads', '9']]);
  assert.equal(idle.context.recordPortalAlerts([{ ...lead, key: 'lead:10', recordId: '10' }]), 'lead:10');
  assert.equal(idle.opened.length, 1, 'a second alert inside the cooldown is offered, not opened'); assert.equal(idle.toastHost.children.length, 1);
  const cases = [['typing', { drawer: false, active: { tagName: 'TEXTAREA' } }], ['record open', { drawer: true }], ['dialog open', { drawer: false, modal: 1 }], ['hidden tab', { drawer: false, hidden: true }], ['sound muted', { drawer: false, muted: true }], ['auto-open off', { drawer: false, pref: 'off' }]];
  for (const [name, options] of cases) {
    const box = sandbox(options);
    assert.equal(box.context.recordPortalAlerts([lead]), 'lead:9', name);
    assert.equal(box.opened.length, 0, name + ': not opened'); assert.equal(box.toastHost.children.length, 1, name + ': offered');
    const offer = box.toastHost.children[0];
    assert.equal(offer.children[0].textContent, 'New lead #9');
    offer.children[1].listeners.click[0](); assert.deepEqual(box.opened, [['leads', '9']], name + ': Open opens the pop-up');
  }
  const later = sandbox({ drawer: false });
  later.context.recordPortalAlerts([{ key: 'order:1', kind: 'order', module: 'orders', recordId: 'o1' }, { key: 'step:2', kind: 'handoff', module: 'orders', recordId: 'o2' }]);
  assert.deepEqual(later.opened, [['orders', 'o2']], 'the newest piece of work opens');
});

test('the auto-open preference toggles from the pop-up footer and an auto-opened record is labelled', () => {
  const box = sandbox({ drawer: false });
  box.context.recordPortalAlerts([{ key: 'lead:5', kind: 'lead', module: 'leads', recordId: 'lead-5' }]);
  const state = { ...box.state, module: 'leads', id: 'lead-5', data: { record: { id: 'lead-5', name: 'Lead Sample' }, activity: [] } };
  box.context.S.drawer = state; box.context.recordPortalRender(state);
  assert.match(box.host.innerHTML, /new work for you/); assert.match(box.host.innerHTML, /Auto-open new work: On/);
  box.context.recordPortalAction({ dataset: { rportAction: 'auto' } });
  assert.equal(box.store.get('auapw.recordPortal.autoOpen'), 'off'); assert.match(box.host.innerHTML, /Auto-open new work: Off/);
  box.context.recordPortalAction({ dataset: { rportAction: 'auto' } }); assert.equal(box.store.has('auapw.recordPortal.autoOpen'), false);
  box.context.recordPortalAction({ dataset: { rportAction: 'full', tab: 'ai' } }); assert.equal(state.portal, 'full'); assert.equal(state.tab, 'ai');
  box.context.recordPortalAction({ dataset: { rportAction: 'portals' } }); assert.equal(state.portal, 'sales');
});

test('styles follow the steel theme, stop motion when paused or reduced, and become a full-screen sheet on phones', () => {
  for (const name of ['--steel-frame', '--steel-dark', '--brushed', '--neon']) assert.ok(css.includes(`var(${name},`), name + ' has a fallback');
  assert.match(css, /\[data-motion="paused"\][^{]*\.drawer\.record-portal[^{]*\{animation:none!important\}/);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{\.drawer\.record-portal,\.rport-art-gear/);
  assert.match(css, /@media\(max-width:700px\)\{[^@]*\.drawer\.record-portal\{width:100%;height:100%;border-radius:0/);
  assert.match(css, /\.drawer\.record-portal\{[^}]*border-image:none/, 'rounded steel case is not overridden by the drawer frame');
});

test('"Back to the 4 portals" in the classic drawer works, and focus keys are escaped selectors', () => {
  const box = sandbox();
  box.state.pipeline = { view: view(), loading: false };
  box.state.portal = 'full'; box.state.portalLast = 'buying'; box.state.portalChosen = true; box.state.portalTeamApplied = true;
  assert.match(box.context.recordPortalBackButton(box.state), /data-rport-action="portals"/);
  const click = button => { let prevented = false; for (const fn of box.docListeners.click || []) fn({ target: { closest: selector => selector === '[data-rport-action]' ? button : null }, preventDefault() { prevented = true; } }); return prevented; };
  const back = { dataset: { rportAction: 'portals' }, closest: () => null };
  assert.equal(click(back), true, 'the classic drawer button is handled at the document level');
  assert.equal(box.state.portal, 'buying', 'the user returns to the portal they came from');
  // Inside the portal dialog its own listener handles the button; the document handler stays out of it.
  const renders = box.context.renders, inside = { dataset: { rportAction: 'auto' }, closest: selector => selector === '.record-portal' ? {} : null };
  assert.equal(click(inside), false); assert.equal(box.context.renders, renders);
  assert.equal(box.context.rportFocusKey({ dataset: { pipelineAction: 'tag', tag: 'a"b] x' } }), '[data-pipeline-action="tag"][data-tag="a\\"b\\]\\ x"]');
  assert.equal(box.context.rportFocusKey({ dataset: {}, id: 'rport-tab-sales' }), '#rport-tab-sales');
});
