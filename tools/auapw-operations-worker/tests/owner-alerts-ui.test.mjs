import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { UI_HTML } from '../src/ui.js';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const source = read('src/owner-alerts-ui.js');
const css = read('src/owner-alerts-ui.css');
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STATUS = {
  storageReady: true, notice: '',
  settings: { away: true, awaySince: '2026-12-10T06:00:00.000Z', alertsEnabled: true, revision: 3 },
  sending: { ready: true, reason: 'ready', message: 'Sending is on.' },
  secrets: [{ name: 'JUSTCALL_API_KEY', status: 'configured' }, { name: 'JUSTCALL_API_SECRET', status: 'configured' }, { name: 'JUSTCALL_FROM_NUMBER', status: 'configured' }, { name: 'OWNER_PHONE', status: 'missing' }],
  call: { available: false, channel: 'sms', reason: 'Phone calls are not available.' },
  limits: { reportIntervalMinutes: 120, minGapMinutes: 30, maxPerDay: 12, escalationThreshold: 3, escalationWindowHours: 24 },
  usage: { last24h: 2 },
  sends: [{ kind: 'report', status: 'sent', reason: '', httpStatus: 200, chars: 210, at: '2026-12-10T08:00:00.000Z' }, { kind: 'escalation', status: 'failed', reason: 'http_401', httpStatus: 401, chars: 90, at: '2026-12-10T07:00:00.000Z' }],
  escalations: [{ agent: 'Ravi<script>', team: 'sales', count: 3, ownerNotified: true, at: '2026-12-10T07:00:00.000Z' }]
};
const PREVIEW = {
  basis: 'since_away', chars: 120, notice: 'Counts only.', text: 'AUAPW CRM 11:30-13:30 IST\nNew leads 3, orders 1 <b>',
  report: { from: '2026-12-10T06:00:00.000Z', to: '2026-12-10T08:00:00.000Z', newLeads: 3, newOrders: 1, stageMoves: 4, warnings: 2, blocks: 1, coaching: 2, logistics: { exceptions: 1, newExceptions: 1, openClaims: 1, claimUpdates: 0 }, escalations: [{}], staff: { online: 1, offline: 4, total: 5 } }
};
const HEALTH = {
  bindings: [{ name: 'OPS', label: 'Operations database', status: 'present' }, { name: 'AI', label: 'Workers AI', status: 'missing' }],
  secrets: [{ group: 'Owner alerts (required)', items: [{ name: 'OWNER_PHONE', status: 'missing' }] }, { group: 'AI providers (optional)', items: [{ name: 'OPENAI_API_KEY', status: 'configured' }] }],
  schemas: [{ file: 'schema.sql', label: 'Core', database: 'OPS', status: 'applied', missing: [] }, { file: 'owner-alerts-schema.sql', label: 'Owner alerts', database: 'OPS', status: 'not applied', missing: ['ops_owner_alert_sends'] }],
  aiProviders: [{ id: 'openai', label: 'OpenAI', status: 'configured' }],
  ownerAlerts: { alertsEnabled: true, away: false, sending: 'off', call: 'not available', reason: 'OWNER_PHONE is missing.' },
  cron: { schedule: '*/15 * * * *', ownerAlertsLastRunAt: '2026-12-10T08:00:00.000Z', assistantSchedulerLastRunAt: null }
};
const SHIFTS = {
  scope: 'managed', day: '2026-12-10', today: '2026-12-10', storageReady: true, notice: '', countKeys: ['actions', 'recordsOpened', 'warnings', 'blocks'],
  agents: [{ userId: 'u1', name: 'Fixture <Agent>', role: 'sales', source: 'sign_out', counts: { actions: 5, recordsOpened: 2, warnings: 1, blocks: 0 }, firstAt: '2026-12-10T04:00:00.000Z', lastAt: '2026-12-10T08:00:00.000Z' }],
  totals: { actions: 5, recordsOpened: 2, warnings: 1, blocks: 0 }
};

function element(key) {
  const listeners = {};
  return { key, innerHTML: '', textContent: '', dataset: {}, disabled: false, firstChild: null, children: [], attrs: {}, listeners,
    classList: { add() {}, remove() {}, toggle() {} }, setAttribute(name, value) { this.attrs[name] = String(value); }, removeAttribute() {},
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); }, insertBefore(child) { this.children.unshift(child); }, remove() { this.removed = true; },
    querySelector: () => null, querySelectorAll: () => [] };
}
function sandbox({ role = 'admin', meta = { canManage: true, canViewShiftReports: true, away: false, revision: 3 }, responses = {} } = {}) {
  const nodes = new Map(), calls = [], toasts = [], base = { normalize: [], nav: 0, navigate: [], render: 0 };
  const $ = selector => { if (selector === '#owner-away-toggle') return nodes.get(selector) || null; if (!nodes.has(selector)) nodes.set(selector, element(selector)); return nodes.get(selector); };
  const data = { '/api/owner/status': STATUS, '/api/owner/report': PREVIEW, '/api/owner/health': HEALTH, '/api/owner/shift-reports': SHIFTS, ...responses };
  const context = {
    console, URL, URLSearchParams, Date, Map, Set, JSON, Promise, Number, String,
    S: { user: { id: 'u-admin', role, name: 'Fixture Owner' }, meta: { ownerAlerts: meta }, request: 0, route: 'owner/alerts' },
    document: { createElement: tag => { const node = element(tag); nodes.set('#owner-away-toggle', node); return node; }, addEventListener() {}, querySelectorAll: () => [] },
    $, $$: () => [], esc: escape, human: v => String(v).replace(/_/g, ' '), icon: name => `<i data-icon="${name}"></i>`,
    empty: (title, description) => `<div class="empty"><h3>${escape(title)}</h3><p>${escape(description)}</p></div>`,
    pageHeader: (title, description, actions = '', eyebrow = '') => `<header><small>${escape(eyebrow)}</small><h1>${escape(title)}</h1><p>${escape(description)}</p>${actions}</header>`,
    errorPanel: message => `<div class="table-error">${escape(message)}</div>`, companyText: v => v,
    toast: (message, error) => toasts.push([message, !!error]),
    api: async (path, options = {}) => { calls.push([path, options]); const key = Object.keys(data).find(prefix => path.startsWith(prefix)); const value = data[key]; if (value instanceof Error) throw value; return typeof value === 'function' ? value(path, options) : value; },
    splitRoute: route => { const raw = String(route || '').replace(/^#\//, ''); const q = raw.indexOf('?'); return { path: q < 0 ? raw : raw.slice(0, q), query: q < 0 ? '' : raw.slice(q + 1) }; },
    normalizeRoute: route => { base.normalize.push(route); return 'missing'; },
    buildNav: () => { base.nav++; $('#primary-nav').innerHTML = '<button type="button" class="nav-item" data-route="overview">Dashboard</button><button type="button" class="nav-item" data-route="settings">Settings</button>'; },
    navigate: route => { base.navigate.push(route); },
    renderRoute: async () => { base.render++; },
  };
  vm.createContext(context);
  vm.runInContext(source + '\n;globalThis.out={OWN,renderOwnerAwayToggle,setOwnerAway,renderOwnerWorkspace,normalizeRoute,buildNav,navigate,renderRoute};', context);
  return { ui: context.out, context, nodes, $, calls, toasts, base };
}

test('template, build, packaging and worker hooks wire the owner alerts module in once', () => {
  const html = read('src/ui.html'), build = read('scripts/build.mjs'), pack = read('scripts/package-upload.mjs'), worker = read('src/worker.js');
  assert.ok(html.indexOf('__INVENTORY_UI_STYLES__') < html.indexOf('__OWNER_ALERTS_UI_STYLES__') && html.indexOf('__OWNER_ALERTS_UI_STYLES__') < html.indexOf('__THEME_UI_STYLES__'));
  assert.ok(html.indexOf('__INVENTORY_UI_CODE__') < html.indexOf('__OWNER_ALERTS_UI_CODE__') && html.indexOf('__OWNER_ALERTS_UI_CODE__') < html.indexOf('__THEME_UI_CODE__'));
  assert.match(build, /\['owner-alerts','OWNER_ALERTS'\]/);assert.match(build, /\|OWNER_ALERTS\|/);
  for (const name of ["'owner-alerts.js'", "'src/owner-alerts-ui.js'", "'src/owner-alerts-ui.css'", "'owner-alerts-schema.sql'"]) assert.ok(pack.includes(name), name);
  assert.match(worker, /from '\.\/owner-alerts\.js';/);
  assert.equal(worker.match(/handleOwnerAlertsApi\(/g).length, 1);
  assert.match(worker, /async scheduled\(controller,env,ctx\)\{[^]*?runOwnerAlertCron\(env\)[^]*?scheduledRun\(env\)/);
  assert.ok(UI_HTML.includes(source), 'built shell embeds the owner alerts module byte-for-byte');
  assert.equal(UI_HTML.indexOf(source), UI_HTML.lastIndexOf(source));
  assert.ok(UI_HTML.includes(css));
  assert.doesNotMatch(UI_HTML, /__OWNER_ALERTS_UI_(?:CODE|STYLES)__/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|<\/script|\son[a-z]+=/i);
  assert.doesNotMatch(source, /JUSTCALL_API_SECRET|OWNER_PHONE\s*[:=]/, 'the browser never handles secret values');
  const config = JSON.parse(read('wrangler.json'));assert.deepEqual(config.triggers?.crons, ['*/15 * * * *'], 'the existing cron trigger runs owner alerts');
});

test('router wrappers add owner routes and navigation for the right roles and delegate everything else', async () => {
  const { ui, base, $ } = sandbox();
  assert.equal(ui.normalizeRoute('owner'), 'owner/alerts');
  assert.equal(ui.normalizeRoute('#/owner/health'), 'owner/health');
  assert.equal(ui.normalizeRoute('owner/shifts?day=2026-12-10'), 'owner/shifts?day=2026-12-10');
  assert.equal(ui.normalizeRoute('admin/health'), 'owner/health');
  assert.equal(ui.normalizeRoute('owner/secret'), 'missing');assert.deepEqual(base.normalize, ['owner/secret']);
  ui.buildNav();
  const nav = $('#primary-nav').innerHTML;
  assert.ok(nav.indexOf('owner/shifts') < nav.indexOf('owner/alerts') && nav.indexOf('owner/alerts') < nav.indexOf('owner/health') && nav.indexOf('owner/health') < nav.indexOf('data-route="settings"'));
  ui.buildNav();assert.equal($('#primary-nav').innerHTML.match(/owner\/alerts/g).length, 1);
  const manager = sandbox({ role: 'manager', meta: { canManage: false, canViewShiftReports: true } });
  manager.ui.buildNav();
  assert.match(manager.$('#primary-nav').innerHTML, /owner\/shifts/);assert.doesNotMatch(manager.$('#primary-nav').innerHTML, /owner\/alerts|owner\/health/);
  const agent = sandbox({ role: 'sales', meta: { canManage: false, canViewShiftReports: false } });
  agent.ui.buildNav();assert.doesNotMatch(agent.$('#primary-nav').innerHTML, /owner\//);
  const { context } = sandbox();context.S.route = 'overview';await context.out.renderRoute();
  assert.equal(context.out.OWN.epoch, 1);
});

test('the top bar shows I am away / I am available for the administrator only and saves with the revision', async () => {
  const { ui, $, calls, toasts, context } = sandbox({ responses: { '/api/owner/settings': { settings: { away: true, awaySince: 't', alertsEnabled: true, revision: 4 }, sending: { ready: true } } } });
  ui.buildNav();
  const button = $('#owner-away-toggle');
  assert.ok(button);assert.equal($('.topbar-right').children[0], button);
  assert.match(button.innerHTML, /I’m available/);assert.equal(button.attrs['aria-pressed'], 'false');assert.match(button.className, /available/);
  await button.onclick();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.find(call => call[0] === '/api/owner/settings'))), ['/api/owner/settings', { method: 'POST', body: { expectedRevision: 3, away: true } }]);
  assert.equal(context.S.meta.ownerAlerts.away, true);assert.equal(context.S.meta.ownerAlerts.revision, 4);
  assert.match(button.innerHTML, /I’m away/);assert.equal(button.attrs['aria-pressed'], 'true');
  assert.match(toasts.at(-1)[0], /Marked away\. SMS reports will be sent/);
  assert.ok(calls.some(call => call[0] === '/api/owner/status'), 'the owner page refreshes after the change');
  const manager = sandbox({ role: 'manager', meta: { canManage: false, canViewShiftReports: true } });
  manager.ui.buildNav();assert.equal(manager.$('#owner-away-toggle'), null);
  assert.equal(await manager.ui.setOwnerAway(true), false);assert.equal(manager.calls.length, 0);
});

test('a failed toggle reports the error and reloads the saved state', async () => {
  const { ui, toasts, context } = sandbox({ responses: { '/api/owner/settings': new Error('Owner alerts changed in another tab. Reload and try again.'), '/api/meta': { ownerAlerts: { canManage: true, away: true, revision: 7 } } } });
  ui.buildNav();
  assert.equal(await ui.setOwnerAway(true), false);
  assert.deepEqual(toasts.at(-1), ['Owner alerts changed in another tab. Reload and try again.', true]);
  assert.equal(context.S.meta.ownerAlerts.revision, 7);
});

test('the owner alerts page renders the switch, secret states, preview, escalations and history with escaping', async () => {
  const { ui, $, context } = sandbox();
  await ui.renderOwnerWorkspace({ view: 'alerts', params: new URLSearchParams(), requestId: context.S.request });
  const page = $('#page').innerHTML;
  for (const text of ['You are away', 'Owner alerts', 'Sending on', 'JUSTCALL_API_KEY', 'OWNER_PHONE', 'Missing', 'Report preview', 'Send report now', 'Phone calls are not available.', 'Escalations', 'Send history', 'every 2 hours', '12 texts a day (2 in the last 24 hours)']) assert.ok(page.includes(text), text);
  assert.ok(page.includes('Ravi&lt;script&gt;'));assert.ok(!page.includes('<script>'));
  assert.ok(page.includes('New leads 3, orders 1 &lt;b&gt;'));
  assert.match(page, /data-own-action="alerts" checked/);
  assert.match(page, /Urgent escalation/);assert.match(page, /HTTP 401/);
  assert.match(page, /2 \/ 1/, 'warned / blocked tile');
  const off = sandbox({ responses: { '/api/owner/status': { ...STATUS, settings: { ...STATUS.settings, away: false, alertsEnabled: false }, sending: { ready: false, reason: 'alerts_off', message: 'Owner alerts is off.' }, sends: [], escalations: [] } } });
  await off.ui.renderOwnerWorkspace({ view: 'alerts', params: new URLSearchParams(), requestId: off.context.S.request });
  const offPage = off.$('#page').innerHTML;
  assert.match(offPage, /You are available/);assert.match(offPage, /Sending off/);assert.match(offPage, /data-own-action="send" disabled/);
  assert.match(offPage, /No escalations/);assert.match(offPage, /Nothing sent yet/);
  assert.doesNotMatch(offPage, /data-own-action="alerts" checked/);
});

test('administrator-only pages refuse other roles in the browser too', async () => {
  const { ui, $, calls, context } = sandbox({ role: 'manager', meta: { canManage: false, canViewShiftReports: false } });
  for (const view of ['alerts', 'health']) {
    await ui.renderOwnerWorkspace({ view, params: new URLSearchParams(), requestId: context.S.request });
    assert.match($('#page').innerHTML, /Not available/);
  }
  await ui.renderOwnerWorkspace({ view: 'shifts', params: new URLSearchParams(), requestId: context.S.request });
  assert.match($('#page').innerHTML, /Not a team manager/);
  assert.equal(calls.length, 0);
});

test('the health page lists bindings, secrets, schemas, AI providers and the last cron run', async () => {
  const { ui, $, context } = sandbox();
  await ui.renderOwnerWorkspace({ view: 'health', params: new URLSearchParams(), requestId: context.S.request });
  const page = $('#page').innerHTML;
  for (const text of ['System health', 'Bindings', '1/2', 'Schemas applied', 'owner-alerts-schema.sql', 'not applied', 'ops_owner_alert_sends', 'OPENAI_API_KEY', 'AI providers', 'Owner alerts cron', 'Not run yet', 'not available', 'OWNER_PHONE is missing.']) assert.ok(page.includes(text), text);
});

test('the shift reports page shows per-agent counts and totals for managers', async () => {
  const { ui, $, calls, context } = sandbox({ role: 'manager', meta: { canManage: false, canViewShiftReports: true } });
  await ui.renderOwnerWorkspace({ view: 'shifts', params: new URLSearchParams('day=2026-12-09'), requestId: context.S.request });
  assert.equal(calls[0][0], '/api/owner/shift-reports?day=2026-12-09');
  const page = $('#page').innerHTML;
  assert.ok(page.includes('Fixture &lt;Agent&gt;'));assert.match(page, /At sign-out/);assert.match(page, /Records opened/);assert.match(page, /class="own-warn">1</);
  assert.match(page, /own-total/);assert.match(page, /No customer details are included/);
  assert.doesNotMatch(page, /Follow-ups/, 'only the returned count keys are shown');
});

test('styles follow the steel theme and stay mobile friendly', () => {
  assert.match(css, /var\(--steel-dark,/);assert.match(css, /var\(--gold,/);
  assert.match(css, /@media ?\(max-width:700px\)/);assert.match(css, /@media ?\(max-width:420px\)/);
  assert.match(css, /\.own-away-toggle/);
  assert.doesNotMatch(css, /<\/style/i);
});
