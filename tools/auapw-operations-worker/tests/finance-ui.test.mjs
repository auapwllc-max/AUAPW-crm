import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { UI_HTML } from '../src/ui.js';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const source = read('src/finance-ui.js');
const css = read('src/finance-ui.css');
const crmSource = read('src/crm-ui.js');
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// The real JustCall helpers from the CRM module, so the call panel is tested against the shared dialer link.
const crmHelpers = ['const CRM_LINKS', 'function crmPhone', 'function crmDialerLink'].map(start => crmSource.split('\n').find(line => line.startsWith(start))).join('\n');

const METHODS = [['card_terminal', 'Card (terminal or phone)'], ['paypal', 'PayPal'], ['zelle', 'Zelle'], ['ach', 'ACH bank transfer'], ['check', 'Business or personal check'], ['cash', 'Cash'], ['other', 'Other']].map(([value, label]) => ({ value, label }));
const SUMMARY = { access: { canUse: true, canManage: true }, methods: METHODS, statuses: ['draft', 'sent', 'partial', 'paid', 'void'], email: { configured: false },
  totals: { outstandingCents: 123456, openCount: 2, paidThisMonthCents: 50000, overdueCount: 1, draftCount: 3 } };
function invoice(overrides = {}) {
  return { id: '11111111-1111-4111-8111-111111111111', number: 'INV-20261212-00AB', customerName: 'Sample <Customer>', customerEmail: 'buyer@example.invalid', customerPhone: '', orderRef: 'SAMPLE-100',
    items: [{ description: 'Used engine <b>2.5L</b>', quantity: 1, unitCents: 250000 }], subtotalCents: 250000, taxCents: 0, shippingCents: 15000, totalCents: 265000, paidCents: 0, balanceCents: 265000,
    status: 'draft', dueDate: '2026-12-31', notes: '', createdByName: 'Preview Owner', createdAt: '2026-12-12T10:00:00Z', sentAt: null, overdue: false, voidReason: '', payments: [], ...overrides };
}
const INVITES = { rows: [{ id: '22222222-2222-4222-8222-222222222222', name: 'Pending <Person>', email: 'p@example.invalid', dashboard: 'sales', dashboardLabel: 'Sales agent', status: 'pending', emailStatus: 'not_configured', createdAt: '2026-12-10T10:00:00Z', createdByName: 'Owner', expiresAt: '2026-12-17T10:00:00Z', acceptedAt: null },
  { id: '33333333-3333-4333-8333-333333333333', name: 'Joined', email: 'j@example.invalid', dashboard: 'finance', dashboardLabel: 'Finance agent', status: 'accepted', emailStatus: 'sent', createdAt: '2026-12-01T10:00:00Z', createdByName: 'Owner', expiresAt: '2026-12-08T10:00:00Z', acceptedAt: '2026-12-02T10:00:00Z' }],
  dashboards: [{ value: 'sales', label: 'Sales agent', description: 'Leads and quotes.' }, { value: 'support', label: 'Support agent', description: 'Tickets.' }, { value: 'finance', label: 'Finance agent', description: 'Invoices first.' }, { value: 'buying_shipping', label: 'Buying & Shipping', description: 'One dashboard.' }],
  email: { configured: false } };
const ACTIVITY = { window: 'today', since: '2026-12-12T00:00:00Z', generatedAt: '2026-12-12T10:00:00Z', focus: '',
  totals: { people: 2, online: 1, activeInWindow: 1, actions: 7, emails: 2, invoices: 1, payments: 1 },
  users: [{ id: 'u-1', name: 'Agent <One>', role: 'sales', active: true, teams: ['sales'], online: true, lastSeenAt: '2026-12-12T09:59:00Z', lastAction: { action: 'note_added', label: 'Added a note', module: 'leads', detail: '', at: '2026-12-12T09:58:00Z' },
    counts: { total: 7, opened: 3, statuses: 1, notes: 2, followups: 1, deals: 0, signins: 1, emails: 2, invoices: 1, invoiceCents: 265000, payments: 1, paymentCents: 50000 }, firstActionAt: '2026-12-12T08:00:00Z', lastActionAt: '2026-12-12T09:58:00Z' },
  { id: 'u-2', name: 'Quiet Two', role: 'staff', active: true, teams: [], online: false, lastSeenAt: null, lastAction: null, counts: {}, firstActionAt: null, lastActionAt: null }],
  feed: [{ id: 'e1', actorId: 'u-1', actorName: 'Agent <One>', role: 'sales', action: 'note_added', label: 'Added a note', module: 'leads', recordId: 'lead-1', outcome: 'completed', detail: 'Called <back>', at: '2026-12-12T09:58:00Z' }] };

function element(key) {
  return { key, innerHTML: '', outerHTML: '', textContent: '', value: '', dataset: {}, isConnected: true, children: [], attrs: {}, classList: { add() {}, remove() {}, toggle() {} },
    setAttribute(name, value) { this.attrs[name] = String(value); }, insertAdjacentHTML(where, html) { this.innerHTML += html; }, querySelector: () => null, querySelectorAll: () => [], focus() {}, select() {} };
}
function sandbox({ role = 'admin', responses = {}, route = 'overview' } = {}) {
  const nodes = new Map(), calls = [], toasts = [], drawers = [], timers = [], intervals = new Map(), cleared = [], base = { normalize: [], nav: 0, navigate: [], render: 0, overview: 0 };
  let uuid = 0, nextInterval = 1;
  const $ = selector => { if (!nodes.has(selector)) nodes.set(selector, element(selector)); return nodes.get(selector); };
  const data = { '/api/finance/access': { canUse: true, canManage: true }, '/api/finance/summary': SUMMARY, '/api/finance/invoices': { rows: [invoice()] }, '/api/invites': INVITES,
    '/api/email/messages': { configured: false, contacts: [{ email: 'buyer@example.invalid', count: 1, lastAt: '2026-12-12T09:00:00Z' }], rows: [] },
    '/api/crm/settings': { ok: true, storageReady: true, revision: 1, preferences: { emailClient: 'system', displayName: '', signature: '', justcallEmail: 'agent@example.invalid', justcallLine: 'Sales line <1>' } },
    '/api/team-activity': ACTIVITY, ...responses };
  const context = {
    console, URL, URLSearchParams, Date, Map, Set, JSON, Promise, Number, String, Intl, Object, Array, Error,
    crypto: { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, '0')}` },
    setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout() {},
    setInterval: fn => { const id = nextInterval++; intervals.set(id, fn); return id; }, clearInterval: id => { cleared.push(id); intervals.delete(id); },
    navigator: { clipboard: { writeText: async text => { context.copied = text; } } },
    S: { user: { id: 'u-admin', role, name: 'Preview Owner' }, meta: { crm: { canRead: true } }, request: 0, route, drawer: null },
    document: { hidden: false, addEventListener() {}, querySelectorAll: () => [] },
    $, $$: () => [], esc: escape, human: v => String(v).replace(/_/g, ' '), icon: name => `<i data-icon="${name}"></i>`,
    empty: (title, description, kind, action = '') => `<div class="empty"><h3>${escape(title)}</h3><p>${escape(description)}</p>${action}</div>`,
    pageHeader: (title, description, actions = '', eyebrow = '') => `<header class="page-header"><small>${escape(eyebrow)}</small><h1>${escape(title)}</h1><p>${escape(description)}</p><div class="page-actions">${actions}</div></header>`,
    errorPanel: message => `<div class="table-error">${escape(message)}</div>`, companyText: v => v,
    toast: (message, error) => toasts.push([message, !!error]), drawDrawer: (body, title) => drawers.push({ body, title }), closeDrawer() {},
    sessionIdentity: () => JSON.stringify([context.S.user?.id, context.S.user?.role]), getModule: key => key === 'users' ? { key } : null,
    api: async (path, options = {}) => { calls.push([path, JSON.parse(JSON.stringify(options))]); const key = Object.keys(data).sort((a, b) => b.length - a.length).find(prefix => path.startsWith(prefix)); const value = data[key]; if (value instanceof Error) throw value; return typeof value === 'function' ? value(path, options) : value; },
    splitRoute: r => { const raw = String(r || '').replace(/^#\//, ''); const q = raw.indexOf('?'); return { path: q < 0 ? raw : raw.slice(0, q), query: q < 0 ? '' : raw.slice(q + 1) }; },
    normalizeRoute: r => { base.normalize.push(r); return 'missing'; },
    buildNav: () => { base.nav++; $('#primary-nav').innerHTML = '<button type="button" class="nav-item" data-route="overview">Dashboard</button><button type="button" class="nav-item" data-route="departments">Team Popats</button>'; },
    navigate: r => { base.navigate.push(r); context.S.route = r; },
    renderRoute: async () => { base.render++; },
    renderOverview: async () => { base.overview++; $('#page .page-header .page-actions').innerHTML = '<button data-action="refresh">Refresh</button>'; },
    manualUserDirectoryHelp: () => '<div class="alert">First sign-in help</div>',
  };
  vm.createContext(context);
  vm.runInContext(crmHelpers + '\n' + source + '\n;globalThis.out={finClaim,FIN,finParseCents,finInputDollars,finInvoicePayload,finPaymentPayload,finInvoiceTotals,finDialerLink,finRelative,finOpenInvoiceForm,finSubmitInvoice,finOpenInvoice,finSendInvoice,finRecordPayment,finVoidInvoice,finInsertNav,finSubmitInvite,finPhoneValid,finInviteCardForTeam,finSaveInviter,finInviteAction,finCopyInviteLink,finSendEmail,finPrepareCall,renderFinanceDesk,renderInboxWorkspace,renderTeamActivity,pauseFinanceView,normalizeRoute,buildNav,navigate,renderRoute,renderOverview,manualUserDirectoryHelp};', context);
  context.out.finClaim(); // startApp builds the nav, which claims the signed-in session
  const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
  const runTimers = async () => { while (timers.length) await timers.shift()(); await flush(); };
  return { ui: context.out, context, nodes, $, calls, toasts, drawers, timers, intervals, cleared, base, flush, runTimers };
}
const posts = calls => calls.filter(([, options]) => options.method === 'POST');

test('template, build and packaging wire the finance module in once without browser storage or inline handlers', () => {
  const html = read('src/ui.html'), build = read('scripts/build.mjs'), pack = read('scripts/package-upload.mjs');
  assert.ok(html.indexOf('__OWNER_ALERTS_UI_STYLES__') < html.indexOf('__FINANCE_UI_STYLES__') && html.indexOf('__FINANCE_UI_STYLES__') < html.indexOf('__THEME_UI_STYLES__'));
  assert.ok(html.indexOf('__USERS_UI_CODE__') < html.indexOf('__FINANCE_UI_CODE__') && html.indexOf('__CRM_UI_CODE__') < html.indexOf('__FINANCE_UI_CODE__'), 'loads after the users and CRM modules it extends');
  assert.ok(html.indexOf('__OWNER_ALERTS_UI_CODE__') < html.indexOf('__FINANCE_UI_CODE__') && html.indexOf('__FINANCE_UI_CODE__') < html.indexOf('__THEME_UI_CODE__'));
  assert.match(build, /\['finance','FINANCE'\]/); assert.match(build, /\|FINANCE\|/);
  for (const name of ["'src/finance-ui.js'", "'src/finance-ui.css'", "'finance-schema.sql'", "'finance.js'", "'invites.js'", "'team-activity.js'"]) assert.ok(pack.includes(name), name);
  assert.ok(UI_HTML.includes(source), 'built shell embeds the finance module byte-for-byte');
  assert.equal(UI_HTML.indexOf(source), UI_HTML.lastIndexOf(source));
  assert.ok(UI_HTML.includes(css));
  assert.doesNotMatch(UI_HTML, /__FINANCE_UI_(?:CODE|STYLES)__/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|indexedDB|document\.cookie/, 'invoice, payment and email data never go into browser storage');
  assert.doesNotMatch(source, /<\/script|\son[a-z]+=["'`]/i, 'no inline event handler attributes');
  assert.doesNotMatch(source, /card_?number|cardNumber|accountNumber|routing_?number|\bcvv\b/i, 'no card or bank account fields exist');
  assert.doesNotMatch(css, /<\/style/i);
  for (const path of ['/api/finance/access', '/api/finance/summary', '/api/finance/invoices', '/send', '/payments', '/void', '/api/invites', '/api/email/messages', '/api/email/send', '/api/crm/settings', '/api/team-activity']) assert.ok(source.includes(path), path);
  assert.match(source, /'\/api\/invites\/'\+encodeURIComponent\(id\)\+'\/'\+kind/); assert.match(source, /'resend':'revoke'/);
  // Every external link this module renders opens without access to the portal window.
  for (const anchor of source.match(/<a [^>]*>/g)) assert.match(anchor, /rel="noopener noreferrer"/, anchor);
});

test('dollars typed by a person become whole cents without floating point drift', () => {
  const { ui } = sandbox();
  const cases = { '': 0, '0': 0, '12': 1200, '12.5': 1250, '12.50': 1250, '0.1': 10, '0.29': 29, '.75': 75, '$1,234.56': 123456, ' 19.99 ': 1999, '1000000': 100000000, '1234567.89': null, '1000000.01': null,
    '12.345': null, '-5': null, 'abc': null, '1,23.00': null, '1e3': null, '12..5': null };
  for (const [input, cents] of Object.entries(cases)) assert.equal(ui.finParseCents(input), cents, JSON.stringify(input));
  for (const value of ['0.29', '1.15', '4.35', '1234.56', '19.99']) assert.ok(Number.isInteger(ui.finParseCents(value)));
  assert.equal(ui.finInputDollars(265000), '2650.00'); assert.equal(ui.finInputDollars(5), '0.05'); assert.equal(ui.finInputDollars(123456), '1234.56');
  assert.deepEqual(JSON.parse(JSON.stringify(ui.finInvoiceTotals({ items: [{ quantity: '2', unitPrice: '0.29' }, { quantity: '1', unitPrice: '1,000' }], shipping: '15', tax: '1.15' }))), { subtotal: 100058, shipping: 1500, tax: 115, total: 101673 });
  assert.equal(ui.finInvoiceTotals({ items: [{ quantity: '0', unitPrice: '1' }], shipping: '', tax: '' }), null);
});

test('the invoice payload matches the documented body and rejects bad lines and account numbers', () => {
  const { ui } = sandbox();
  const values = { customerName: ' Sample Buyer ', customerEmail: 'Buyer@Example.Invalid', customerPhone: '+1 555 010 0000', orderRef: 'SAMPLE-1', items: [{ description: 'Engine', quantity: '2', unitPrice: '1,250.50' }, { description: 'Core charge', quantity: '1', unitPrice: '0' }], shipping: '150', tax: '82.5', dueDate: '2026-12-31', notes: 'Thanks' };
  const payload = JSON.parse(JSON.stringify(ui.finInvoicePayload(values, 'req-1')));
  assert.deepEqual(payload, { requestId: 'req-1', customerName: 'Sample Buyer', customerEmail: 'buyer@example.invalid', customerPhone: '+1 555 010 0000', orderRef: 'SAMPLE-1', items: [{ description: 'Engine', quantity: 2, unitCents: 125050 }, { description: 'Core charge', quantity: 1, unitCents: 0 }], taxCents: 8250, shippingCents: 15000, dueDate: '2026-12-31', notes: 'Thanks' });
  const bad = (patch, message) => assert.throws(() => ui.finInvoicePayload({ ...values, ...patch }, 'r'), message);
  bad({ customerName: '  ' }, /customer name/);
  bad({ items: [] }, /between 1 and 30/);
  bad({ items: Array.from({ length: 31 }, () => ({ description: 'x', quantity: '1', unitPrice: '1' })) }, /between 1 and 30/);
  bad({ items: [{ description: 'Engine', quantity: '1000', unitPrice: '1' }] }, /1 to 999/);
  bad({ items: [{ description: 'Engine', quantity: '1.5', unitPrice: '1' }] }, /1 to 999/);
  bad({ items: [{ description: 'Engine', quantity: '1', unitPrice: '12.345' }] }, /price in dollars/);
  bad({ items: [{ description: 'Engine', quantity: '1', unitPrice: '0' }], shipping: '', tax: '' }, /more than \$0\.00/);
  bad({ dueDate: '12/31/2026' }, /YYYY-MM-DD/);
  bad({ notes: 'Card 4111 1111 1111 1111' }, /card or bank account numbers/);
  bad({ customerEmail: 'not-an-email' }, /valid customer email/);
});

test('one requestId per open invoice form is reused on retry and a new form gets a new one', async () => {
  let attempts = 0;
  const { ui, calls, drawers, toasts } = sandbox({ responses: { '/api/finance/invoices': (path, options) => { if (options.method !== 'POST') return { rows: [] }; attempts++; if (attempts === 1) throw Object.assign(new Error('Finance storage could not be reached. Try again.'), { status: 503 }); return { ok: true, invoice: invoice() }; } } });
  ui.finOpenInvoiceForm();
  assert.equal(drawers.at(-1).title, 'New invoice');
  for (const label of ['Customer name', 'Customer email', 'Customer phone', 'Order reference', 'Due date', 'Shipping ($)', 'Tax ($)', 'Notes for the customer', 'Add line', 'Create invoice']) assert.ok(drawers.at(-1).body.includes(label), label);
  Object.assign(ui.FIN.form.values, { customerName: 'Sample Buyer', items: [{ description: 'Engine', quantity: '1', unitPrice: '2500' }], shipping: '150' });
  const firstId = ui.FIN.form.requestId;
  assert.equal(await ui.finSubmitInvoice(), null);
  assert.equal(toasts.at(-1)[1], true); assert.match(ui.FIN.form.error, /could not be reached/);
  await ui.finSubmitInvoice();
  const sent = posts(calls).filter(([path]) => path === '/api/finance/invoices');
  assert.equal(sent.length, 2);
  assert.equal(sent[0][1].body.requestId, firstId); assert.equal(sent[1][1].body.requestId, firstId, 'the retry reuses the same requestId');
  assert.deepEqual(sent[1][1].body.items, [{ description: 'Engine', quantity: 1, unitCents: 250000 }]); assert.equal(sent[1][1].body.shippingCents, 15000);
  assert.equal(ui.FIN.form, null);
  assert.equal(drawers.at(-1).title, 'Invoice INV-20261212-00AB', 'the saved invoice opens next');
  ui.finOpenInvoiceForm();
  assert.notEqual(ui.FIN.form.requestId, firstId, 'a new form has a new requestId');
});

test('the finance desk shows tiles, the email notice, New invoice first and an escaped invoice list', async () => {
  const { ui, $, calls, context } = sandbox({ route: 'finance' });
  await ui.renderFinanceDesk({ params: new URLSearchParams('status=overdue'), requestId: context.S.request });
  const page = $('#page').innerHTML;
  assert.ok(calls.some(([path]) => path === '/api/finance/summary'));
  assert.ok(calls.some(([path]) => path === '/api/finance/invoices?status=overdue'));
  assert.ok(page.indexOf('data-fin="new-invoice"') < page.indexOf('data-route="inbox"'), 'New invoice comes first, Email & calls is a quick action');
  assert.ok(page.indexOf('New invoice') < page.indexOf('Outstanding') && page.indexOf('Outstanding') < page.indexOf('<table'));
  for (const text of ['Finance desk', '$1,234.56', '2 open invoices', 'Paid this month', '$500.00', 'Drafts', "Server email isn't connected yet", 'INV-20261212-00AB', '$2,650.00', 'Overdue']) assert.ok(page.includes(text), text);
  assert.ok(page.includes('Sample &lt;Customer&gt;')); assert.ok(!page.includes('<Customer>'));
  for (const value of ['', 'open', 'overdue', 'draft', 'sent', 'partial', 'paid', 'void']) assert.ok(page.includes(`<option value="${value}"`), value);
  const denied = sandbox({ role: 'sales', responses: { '/api/finance/summary': Object.assign(new Error('The finance desk is for the finance team and managers.'), { status: 403 }) } });
  await denied.ui.renderFinanceDesk({ params: new URLSearchParams(), requestId: denied.context.S.request });
  assert.match(denied.$('#page').innerHTML, /Not available for your account/);
});

test('sending without server email offers the mailto fallback and Mark as sent with a fresh requestId', async () => {
  const mailto = 'mailto:buyer%40example.invalid?subject=Invoice&body=Hello';
  const { ui, $, calls, toasts } = sandbox({ responses: { '/api/finance/invoices/': (path, options) => path.endsWith('/send') ? (options.body.manual ? { ok: true, invoice: invoice({ status: 'sent', sentAt: '2026-12-12T11:00:00Z' }), email: { status: 'sent', manual: true } } : { ok: true, invoice: invoice(), email: { status: 'not_configured', manual: false, mailto } }) : { invoice: invoice() } } });
  ui.FIN.rows = [invoice()]; ui.FIN.summary = SUMMARY;
  ui.finOpenInvoice(invoice().id);
  await ui.finSendInvoice(invoice().id);
  const notice = $('.drawer [data-fin-invoice]').outerHTML;
  assert.match(notice, /Server email isn&#39;t connected yet, so this invoice was not emailed/);
  assert.ok(notice.includes(`<a class="btn" href="${escape(mailto)}" rel="noopener noreferrer">`)); assert.match(notice, /Open in my email app/); assert.match(notice, /data-fin="mark-sent"/);
  assert.equal(toasts.at(-1)[1], true);
  await ui.finSendInvoice(invoice().id, { manual: true });
  const sends = posts(calls).filter(([path]) => path.endsWith('/send'));
  assert.equal(sends.length, 2);
  assert.deepEqual(Object.keys(sends[0][1].body), ['requestId']);
  assert.equal(sends[1][1].body.manual, true); assert.notEqual(sends[1][1].body.requestId, sends[0][1].body.requestId);
  assert.match(toasts.at(-1)[0], /marked as sent/); assert.equal(ui.FIN.sendResult, null);
  assert.doesNotMatch($('.drawer [data-fin-invoice]').outerHTML, /Open in my email app/);
});

test('payments list every method, default to the balance, refuse card numbers and post whole cents', async () => {
  const { ui, drawers, calls, toasts } = sandbox({ responses: { '/api/finance/invoices/': (path, options) => options.method === 'POST' ? { ok: true, invoice: invoice({ status: 'partial', paidCents: 100000, balanceCents: 165000 }) } : { invoice: invoice() } } });
  ui.FIN.rows = [invoice()]; ui.FIN.summary = SUMMARY;
  ui.finOpenInvoice(invoice().id);
  const body = drawers.at(-1).body;
  for (const method of METHODS) assert.ok(body.includes(`<option value="${method.value}">${escape(method.label)}</option>`), method.value);
  assert.match(body, /value="2650\.00"/, 'amount defaults to the balance');
  assert.match(body, /Transaction ID, check number or confirmation code/); assert.match(body, /Never enter card or bank account numbers/);
  assert.match(body, /Void this invoice/, 'void is offered while nothing is paid');
  assert.throws(() => ui.finPaymentPayload({ method: 'card_terminal', amount: '10', reference: '4111 1111 1111 1111', receivedAt: '2026-12-12', note: '' }, invoice(), METHODS, 'r'), /Never enter card or bank account numbers/);
  assert.throws(() => ui.finPaymentPayload({ method: 'zelle', amount: '2650.01', reference: 'ZL-1', receivedAt: '2026-12-12', note: '' }, invoice(), METHODS, 'r'), /more than the balance/);
  assert.throws(() => ui.finPaymentPayload({ method: 'bitcoin', amount: '1', reference: 'x', receivedAt: '', note: '' }, invoice(), METHODS, 'r'), /how the customer paid/);
  assert.throws(() => ui.finPaymentPayload({ method: 'check', amount: '1', reference: '', receivedAt: '', note: '' }, invoice(), METHODS, 'r'), /check number/);
  assert.equal(ui.finPaymentPayload({ method: 'cash', amount: '1', reference: '', receivedAt: '2026-12-01', note: '' }, invoice(), METHODS, 'r').amountCents, 100);
  await ui.finRecordPayment(invoice().id, { method: 'zelle', amount: '1,000', reference: 'ZL-778', receivedAt: '2026-12-12', note: '' });
  const [path, options] = posts(calls).at(-1);
  assert.equal(path, `/api/finance/invoices/${invoice().id}/payments`);
  assert.deepEqual(options.body, { requestId: options.body.requestId, method: 'zelle', amountCents: 100000, reference: 'ZL-778', receivedAt: '2026-12-12', note: '' });
  assert.match(options.body.requestId, /^00000000-0000-4000-8000-/);
  assert.match(toasts.at(-1)[0], /\$1,000\.00 recorded/);
  const paid = sandbox(); paid.ui.FIN.summary = SUMMARY; paid.ui.FIN.rows = [invoice({ status: 'partial', paidCents: 100 , balanceCents: 264900 })];
  paid.ui.finOpenInvoice(invoice().id);
  assert.doesNotMatch(paid.drawers.at(-1).body, /Void this invoice/, 'no void once a payment exists');
  await ui.finVoidInvoice(invoice().id, '');
  assert.match(toasts.at(-1)[0], /reason/);
  await ui.finVoidInvoice(invoice().id, 'Created by mistake');
  assert.deepEqual(Object.keys(posts(calls).at(-1)[1].body), ['requestId', 'reason']);
});

test('navigation shows Finance desk only when access allows it, Email & calls to everyone and Team activity to admins and managers', async () => {
  const admin = sandbox();
  admin.ui.buildNav(); await admin.flush();
  const nav = admin.$('#primary-nav').innerHTML;
  assert.ok(admin.calls.some(([path]) => path === '/api/finance/access'));
  assert.ok(nav.indexOf('team-activity') < nav.indexOf('data-route="finance"') && nav.indexOf('data-route="finance"') < nav.indexOf('data-route="inbox"') && nav.indexOf('data-route="inbox"') < nav.indexOf('data-route="departments"'));
  assert.match(nav, /Finance desk/); assert.match(nav, /Email &amp; calls/); assert.match(nav, /Team activity/);
  admin.ui.buildNav(); await admin.flush();
  assert.equal(admin.$('#primary-nav').innerHTML.match(/data-route="finance"/g).length, 1);
  const agent = sandbox({ role: 'sales', responses: { '/api/finance/access': { canUse: false, canManage: false } } });
  agent.ui.buildNav(); await agent.flush();
  const agentNav = agent.$('#primary-nav').innerHTML;
  assert.match(agentNav, /data-route="inbox"/); assert.doesNotMatch(agentNav, /data-route="finance"|team-activity/);
  const financeAgent = sandbox({ role: 'staff', responses: { '/api/finance/access': { canUse: true, canManage: true } } });
  financeAgent.ui.buildNav(); await financeAgent.flush();
  assert.match(financeAgent.$('#primary-nav').innerHTML, /data-route="finance"/); assert.doesNotMatch(financeAgent.$('#primary-nav').innerHTML, /team-activity/);
  const manager = sandbox({ role: 'manager' }); manager.ui.buildNav(); await manager.flush();
  assert.match(manager.$('#primary-nav').innerHTML, /team-activity/);
});

test('router wrappers own finance, inbox and team-activity routes and delegate everything else', async () => {
  const { ui, base, context, $, calls } = sandbox();
  assert.equal(ui.normalizeRoute('finance'), 'finance'); assert.equal(ui.normalizeRoute('#/finance?status=open'), 'finance?status=open');
  assert.equal(ui.normalizeRoute('inbox?contact=a%40b.c'), 'inbox?contact=a%40b.c'); assert.equal(ui.normalizeRoute('admin/finance'), 'finance');
  assert.equal(ui.normalizeRoute('team-activity?window=7d'), 'team-activity?window=7d');
  assert.equal(ui.normalizeRoute('records/leads'), 'missing'); assert.deepEqual(base.normalize, ['records/leads']);
  ui.navigate('finance'); assert.equal($('#breadcrumb-current').textContent, 'Finance desk');
  ui.navigate('team-activity'); assert.equal($('#breadcrumb-current').textContent, 'Team activity');
  context.S.route = 'inbox'; await ui.renderRoute();
  assert.ok(calls.some(([path]) => path === '/api/email/messages'));
  context.S.route = 'overview'; await ui.renderRoute(); assert.equal(base.render, 1);
  await ui.renderOverview(context.S.request);
  assert.match($('#page .page-header .page-actions').innerHTML, /data-route="inbox"[^>]*>.*Email &amp; calls/, 'dashboard quick action');
  await ui.renderOverview(context.S.request);
  assert.equal($('#page .page-header .page-actions').innerHTML.match(/data-route="inbox"/g).length, 1);
});

test('administrators get an Invite by email card above the user tools; the one-time link is shown when email is not connected', async () => {
  const created = { ok: true, invite: { ...INVITES.rows[0], id: '44444444-4444-4444-8444-444444444444', name: 'New <Agent>', email: 'new@example.invalid', dashboard: 'finance' }, link: 'https://portal.example/invite#' + 'a'.repeat(64), email: { status: 'not_configured', mailto: 'mailto:new%40example.invalid?subject=Invite' } };
  const { ui, $, calls, runTimers, context, toasts } = sandbox({ responses: { '/api/invites': (path, options) => options.method === 'POST' ? created : INVITES, '/api/invites/': (path) => path.endsWith('/resend') ? { ...created, invite: INVITES.rows[0] } : { ok: true, invite: { ...INVITES.rows[0], status: 'revoked' } } } });
  const help = ui.manualUserDirectoryHelp();
  assert.ok(help.indexOf('data-fin-invites') < help.indexOf('First sign-in help'), 'invite card sits above the existing help and keeps it');
  await runTimers();
  const card = $('[data-fin-invites]').innerHTML;
  for (const text of ['Invite by email', 'Sales agent', 'Support agent', 'Finance agent', 'Buying &amp; Shipping', 'Pending &lt;Person&gt;', 'Resend', 'Cancel', 'Accepted', 'Email not connected']) assert.ok(card.includes(text), text);
  assert.equal(card.match(/type="radio"/g).length, 4);
  ui.FIN.inviteForm.values = { name: 'New Agent', email: 'New@Example.Invalid', dashboard: 'finance' };
  const requestId = ui.FIN.inviteForm.requestId;
  await ui.finSubmitInvite(); await runTimers();
  const post = posts(calls).find(([path]) => path === '/api/invites');
  // Assistant and Sales Dialer stay on unless the administrator switches them off on the form.
  assert.deepEqual(post[1].body, { requestId, name: 'New Agent', email: 'new@example.invalid', dashboard: 'finance', jobTitle: '', assistant: true, dialer: true });
  // The form accepts the same numbers as the server: international with +, or a US number.
  for (const phone of ['+298212345', '+44 20 7946 0958', '(555) 555-0142', '1 555 555 0142']) assert.equal(ui.finPhoneValid(phone), true, phone);
  for (const phone of ['555', '+0123456789', '22345678901', 'call me', '+1'.padEnd(31, '0')]) assert.equal(ui.finPhoneValid(phone), false, phone);
  assert.match(card, /starts on Limited access|start[s]? on Limited access/); assert.match(card, /data-fin="invite-suggest"/); assert.match(card, /id="fin-invite-phone"[^>]*type="tel"/);
  const after = $('[data-fin-invites]').innerHTML;
  assert.match(after, /Email sending isn't connected yet/); assert.match(after, /shown only now/);
  assert.ok(after.includes(`value="${created.link}" data-fin-invite-link`)); assert.match(after, /readonly/); assert.match(after, /data-fin="invite-copy"/);
  assert.match(after, /href="mailto:new%40example\.invalid\?subject=Invite" rel="noopener noreferrer">/);
  assert.notEqual(ui.FIN.inviteForm?.requestId, requestId, 'the next invitation gets a new requestId');
  await ui.finCopyInviteLink(); assert.equal(context.copied, created.link);
  await ui.finInviteAction('revoke', INVITES.rows[0].id);
  assert.equal(posts(calls).filter(([path]) => path.endsWith('/revoke')).length, 0, 'cancel asks for confirmation first');
  await ui.finInviteAction('revoke', INVITES.rows[0].id);
  assert.ok(posts(calls).some(([path]) => path === `/api/invites/${INVITES.rows[0].id}/revoke`));
  await ui.finInviteAction('resend', INVITES.rows[0].id);
  assert.ok(posts(calls).some(([path]) => path === `/api/invites/${INVITES.rows[0].id}/resend`));
  assert.match(toasts.at(-1)[0], /Send it yourself/);
  const sent = sandbox({ responses: { '/api/invites': (path, options) => options.method === 'POST' ? { ...created, email: { status: 'sent' } } : INVITES } });
  sent.ui.manualUserDirectoryHelp(); await sent.runTimers();
  sent.ui.FIN.inviteForm.values = { name: 'New Agent', email: 'new@example.invalid', dashboard: 'sales' };
  await sent.ui.finSubmitInvite(); await sent.runTimers();
  assert.match(sent.$('[data-fin-invites]').innerHTML, /Invitation emailed to new@example\.invalid/);
  assert.doesNotMatch(sent.$('[data-fin-invites]').innerHTML, /data-fin-invite-link/);
  const manager = sandbox({ role: 'manager' });
  assert.equal(manager.ui.manualUserDirectoryHelp(), '<div class="alert">First sign-in help</div>');
  await manager.runTimers(); assert.equal(manager.calls.length, 0);
});

test('Email & calls shows conversations, the not-connected notice, mailto fallback and the JustCall dialer', async () => {
  const thread = [{ id: 'm2', toEmail: 'buyer@example.invalid', subject: 'Second', body: 'Later <b>reply</b>', status: 'not_configured', relatedType: '', relatedId: '', sentByName: 'Agent', createdAt: '2026-12-12T09:00:00Z' }, { id: 'm1', toEmail: 'buyer@example.invalid', subject: 'First', body: 'Hello', status: 'sent', relatedType: 'invoice', relatedId: 'x', sentByName: 'Agent', createdAt: '2026-12-11T09:00:00Z' }];
  const { ui, $, calls, context } = sandbox({ role: 'sales', route: 'inbox', responses: { '/api/email/messages?': { configured: false, contacts: [], rows: thread }, '/api/email/send': { ok: true, message: { id: 'm3', status: 'not_configured' }, email: { status: 'not_configured', mailto: 'mailto:buyer%40example.invalid?subject=Hi' } } } });
  await ui.renderInboxWorkspace({ params: new URLSearchParams('contact=buyer@example.invalid'), requestId: context.S.request });
  assert.ok(calls.some(([path]) => path === '/api/email/messages?contact=buyer%40example.invalid'));
  let page = $('#page').innerHTML;
  assert.ok(page.includes("Server email isn't connected yet. Messages are saved here and open in your own email app."));
  assert.ok(page.indexOf('First') < page.indexOf('Second'), 'newest message last');
  assert.ok(page.includes('Later &lt;b&gt;reply&lt;/b&gt;'));
  assert.ok(page.includes('Your JustCall line: <strong>Sales line &lt;1&gt;</strong>'));
  assert.match(page, /<a class="btn primary fin-call-btn" data-fin="call" href="https:\/\/app\.justcall\.io\/dialer" target="_blank" rel="noopener noreferrer">/);
  assert.equal(ui.finDialerLink('+1 (555) 010-0000'), 'https://app.justcall.io/dialer?numbers=%2B15550100000', 'uses the CRM dialer helper');
  const anchor = { href: '' };
  ui.FIN.inbox.phone = '555'; assert.equal(ui.finPrepareCall(anchor), null); assert.match(ui.FIN.inbox.callError, /international phone number/);
  ui.FIN.inbox.phone = '+15550100000'; assert.equal(ui.finPrepareCall(anchor), 'https://app.justcall.io/dialer?numbers=%2B15550100000'); assert.equal(anchor.href, 'https://app.justcall.io/dialer?numbers=%2B15550100000');
  Object.assign(ui.FIN.inbox.compose.values, { to: 'buyer@example.invalid', subject: 'Hi', body: 'Your part shipped.' });
  const requestId = ui.FIN.inbox.compose.requestId;
  await ui.finSendEmail();
  const post = posts(calls).find(([path]) => path === '/api/email/send');
  assert.deepEqual(post[1].body, { requestId, to: 'buyer@example.invalid', subject: 'Hi', body: 'Your part shipped.' });
  page = $('#page').innerHTML;
  assert.match(page, /<a class="btn" href="mailto:buyer%40example\.invalid\?subject=Hi" rel="noopener noreferrer">/);
  Object.assign(ui.FIN.inbox.compose.values, { to: 'buyer@example.invalid', subject: 'Card', body: 'Card 4111111111111111' });
  await ui.finSendEmail();
  assert.equal(posts(calls).filter(([path]) => path === '/api/email/send').length, 1, 'card numbers are refused before sending');
});

test('Team activity is for admins and managers, uses the window and user filters, escapes text and stops refreshing when left', async () => {
  const blocked = sandbox({ role: 'sales', route: 'team-activity' });
  await blocked.ui.renderTeamActivity({ params: new URLSearchParams(), requestId: blocked.context.S.request });
  assert.match(blocked.$('#page').innerHTML, /Not available for your role/); assert.equal(blocked.calls.length, 0); assert.equal(blocked.intervals.size, 0);
  const { ui, $, calls, context, intervals, cleared } = sandbox({ role: 'manager', route: 'team-activity?window=7d&user=u-1' });
  await ui.renderTeamActivity({ params: new URLSearchParams('window=7d&user=u-1'), requestId: context.S.request });
  assert.equal(calls[0][0], '/api/team-activity?window=7d&user=u-1');
  const page = $('#page').innerHTML;
  for (const text of ['Team activity', 'Today', '7 days', '30 days', 'Team members', 'Online now', 'Active in period', 'Actions', 'Emails', 'Invoices', 'Payments', 'Online', 'Not seen yet', 'Added a note', '$2,650.00', '$500.00', 'Show everyone', 'Activity · Agent &lt;One&gt;', 'Called &lt;back&gt;']) assert.ok(page.includes(text), text);
  assert.ok(!page.includes('<One>') && !page.includes('<back>'));
  assert.match(page, /data-route="team-activity\?window=7d"[^>]*>.*Show everyone/, 'reset keeps the window and drops the user');
  assert.match(page, /data-route="team-activity\?window=30d&amp;user=u-1"/, 'window switch keeps the focused user');
  assert.match(page, /data-route="team-activity\?window=7d&amp;user=u-2"/, 'each person filters the feed');
  assert.equal(intervals.size, 1);
  const [id, tick] = [...intervals][0];
  await tick(); assert.equal(calls.length, 2, 'refreshes while visible and on the route');
  context.document.hidden = true; await tick(); assert.equal(calls.length, 2, 'no refresh while the tab is hidden');
  context.document.hidden = false;
  context.S.route = 'overview'; await ui.renderRoute();
  assert.ok(cleared.includes(id)); assert.equal(intervals.size, 0, 'leaving the route clears the timer');
  assert.equal(ui.finRelative('2026-12-12T09:55:00Z', Date.parse('2026-12-12T10:00:00Z')), '5 min ago');
  assert.equal(ui.finRelative('2026-12-10T10:00:00Z', Date.parse('2026-12-12T10:00:00Z')), '2 days ago');
  assert.equal(ui.finRelative(null), 'never');
});

test('styles reuse the portal theme variables and stay mobile friendly', () => {
  assert.match(css, /var\(--line\)/); assert.match(css, /var\(--muted\)/); assert.match(css, /var\(--teal,/);
  assert.match(css, /@media \(max-width:700px\)/); assert.match(css, /\.fin-inbox\{[^}]*grid-template-columns:1fr/);
  assert.doesNotMatch(css, /#fff\b|#ffffff\b/i, 'no hard-coded white surfaces that break the dark theme');
});

test('the invite form takes a JustCall number and login and a manager choice; the administrator chooses which managers may invite', async () => {
  const dashboards = [{ value: 'sales', label: 'Sales agent', description: '', managerLabel: 'Sales manager' }, { value: 'finance', label: 'Finance agent', description: '' }];
  const list = { ...INVITES, dashboards, emailDomains: ['example.invalid'], canManageInviters: true };
  const created = { ok: true, invite: { ...INVITES.rows[0], id: '55555555-5555-4555-8555-555555555555' }, link: null, email: { status: 'sent' } };
  const managers = { ready: true, managers: [{ userId: 'm-1', name: 'Team <Lead>', email: 'lead@example.invalid', canInvite: false, revision: 0 }] };
  const { ui, $, calls, runTimers, toasts } = sandbox({ responses: { '/api/invites': (path, options) => options.method === 'POST' ? created : list, '/api/admin/invite-permissions': (path, options) => options.method === 'POST' ? { ok: true } : managers } });
  ui.manualUserDirectoryHelp(); await runTimers();
  let card = $('[data-fin-invites]').innerHTML;
  for (const text of ['Company email', 'Must end in @example.invalid', 'JustCall number (optional)', 'JustCall login email (optional)', 'Managers who can invite', 'Team &lt;Lead&gt;', 'Allow to invite']) assert.ok(card.includes(text), text);
  ui.FIN.inviteForm.values = { name: 'Outside Person', email: 'someone@gmail.example', dashboard: 'sales' };
  await ui.finSubmitInvite(); assert.match(ui.FIN.inviteForm.error, /company email/);
  ui.FIN.inviteForm.values = { name: 'New Lead', email: 'lead2@example.invalid', dashboard: 'sales', justcallLine: '(555) 555-0177', justcallEmail: 'Lead2@Example.invalid', asManager: true };
  await ui.finSubmitInvite(); await runTimers();
  const post = calls.filter(([path, o]) => path === '/api/invites' && o.method === 'POST').at(-1);
  assert.equal(post[1].body.justcallLine, '(555) 555-0177'); assert.equal(post[1].body.justcallEmail, 'lead2@example.invalid'); assert.equal(post[1].body.asManager, true);
  ui.FIN.inviteForm.values = { name: 'Money Person', email: 'money@example.invalid', dashboard: 'finance', asManager: true };
  await ui.finSubmitInvite(); await runTimers();
  assert.equal('asManager' in calls.filter(([path, o]) => path === '/api/invites' && o.method === 'POST').at(-1)[1].body, false, 'finance has no manager choice');
  await ui.finSaveInviter('m-1', true, 0); await runTimers();
  assert.deepEqual(calls.filter(([path, o]) => path === '/api/admin/invite-permissions' && o.method === 'POST').at(-1)[1].body, { userId: 'm-1', canInvite: true, expectedRevision: 0 });
  assert.match(toasts.at(-1)[0], /can now invite/);
  card = $('[data-fin-invites]').innerHTML;
  assert.ok(card.includes('data-fin="invite-permission"'));
});

test('a manager sees the invite card on My team only when the administrator allows it', async () => {
  const denied = Object.assign(new Error('Only the administrator, or a manager the administrator allows, can invite team members.'), { status: 403 });
  const off = sandbox({ role: 'manager', responses: { '/api/invites': denied } });
  const html = off.ui.finInviteCardForTeam(); await off.runTimers();
  assert.match(html, /data-fin-invites/);
  assert.equal(off.$('[data-fin-invites]').innerHTML, '', 'no card, no error, when not allowed');
  const on = sandbox({ role: 'manager', responses: { '/api/invites': { ...INVITES, dashboards: [{ value: 'sales', label: 'Sales agent', description: '' }], canManageInviters: false } } });
  on.ui.finInviteCardForTeam(); await on.runTimers();
  const card = on.$('[data-fin-invites]').innerHTML;
  assert.match(card, /Send invitation/); assert.doesNotMatch(card, /Managers who can invite/); assert.doesNotMatch(card, /Join as/);
  assert.match(card, /Only the administrator can give All access/);
  assert.equal(sandbox({ role: 'sales' }).ui.finInviteCardForTeam(), '');
});
