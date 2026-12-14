import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/oversight-ui.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/oversight-ui.css', import.meta.url), 'utf8');
const template = readFileSync(new URL('../src/ui.html', import.meta.url), 'utf8');
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function sandbox({ alerts = [], muted = false, meta = { canRead: true, canViewTeam: false, canManage: false, alerts: true, alertIntervalSeconds: 20 } } = {}) {
  const store = new Map(muted ? [['auapw.alertSound.muted', '1']] : []), toasts = [], requests = [], timers = [], oscillators = [], listeners = {};
  let queue = [...alerts];
  class FakeAudio { constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; } resume() { return Promise.resolve(); }
    createOscillator() { const o = { type: '', frequency: { value: 0 }, connect: n => n, start() {}, stop() {} }; oscillators.push(o); return o; }
    createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: n => n }; } }
  const elements = new Map();
  const page = { innerHTML: '' };
  const context = {
    S: { user: { id: 'agent-1', role: 'sales', name: 'Fixture Agent' }, meta: { oversight: meta }, request: 1 },
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    window: { AudioContext: FakeAudio, addEventListener: (type, fn) => { listeners[type] = fn; } },
    document: { createElement: () => ({ setAttribute(k, v) { this[k] = v; }, remove() { elements.delete('#alert-sound-toggle'); } }) },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: () => {},
    $: selector => selector === '#page' ? page : selector === '.topbar-right' ? { insertBefore: el => elements.set('#alert-sound-toggle', el) } : elements.get(selector) || null,
    $$: () => [], esc: escape, human: v => String(v).replace(/_/g, ' '), icon: n => `<i data-icon="${n}"></i>`, empty: (t) => `<div class="empty">${escape(t)}</div>`,
    pageHeader: (t, d) => `<h1>${escape(t)}</h1><p>${escape(d)}</p>`, toast: (m, e) => toasts.push({ m, e: !!e }), buildNav: () => {},
    api: async (path) => { requests.push(path); if (path.startsWith('/api/alerts')) { const since = new URL('http://x' + path).searchParams.get('since'); if (!since) return { cursor: '2026-12-01T10:00:00.000Z', alerts: [] }; const out = queue; queue = []; return { cursor: '2026-12-01T10:05:00.000Z', alerts: out }; } throw new Error('unexpected ' + path); },
    crypto: { randomUUID: () => '11111111-1111-4111-8111-111111111111' }, JSON, Date, Math, Number, String, Set, Map, Promise, Array, Object, URLSearchParams, encodeURIComponent
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  return { context, store, toasts, requests, timers, oscillators, listeners, elements, page, push: items => { queue.push(...items); } };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('the UI template injects oversight code, styles, routes, navigation and alert lifecycle hooks', () => {
  assert.match(template, /__OVERSIGHT_UI_STYLES__/); assert.match(template, /__OVERSIGHT_UI_CODE__/);
  assert.match(template, /oversight\\\/\(me\|team\|teams\|rules\|board\)/);
  assert.match(template, /item\('oversight\/me','My work'/); assert.match(template, /item\('oversight\/rules','Work rules'/);
  assert.match(template, /S\.meta\.oversight\?\.canViewTeam\?item\('oversight\/team','My team'/);
  assert.match(template, /S\.meta\.oversight\?\.canManage\?item\('oversight\/teams','Team managers'/);
  assert.match(template, /type==='oversight'\)\{[^}]*renderOversightWorkspace/);
  assert.match(template, /startOversightAlerts\(\)/); assert.match(template, /function showAuth\(message=''\)\{if\(typeof stopOversightAlerts==='function'\)stopOversightAlerts\(\)/);
  const build = readFileSync(new URL('../scripts/build.mjs', import.meta.url), 'utf8');
  assert.match(build, /\['oversight','OVERSIGHT'\]/); assert.match(build, /\|OVERSIGHT\)_UI_/);
  if (existsSync(new URL('../src/ui.js', import.meta.url))) { const built = readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8'); assert.doesNotMatch(built, /__OVERSIGHT_UI_(?:CODE|STYLES)__/); assert.match(built, /renderOversightWorkspace/); assert.match(built, /\.ovs-tabs/); }
  for (const name of ['renderOversightWorkspace', 'pauseOversightView', 'startOversightAlerts', 'stopOversightAlerts', 'playAlertChime', 'armOversightAudio']) assert.match(source, new RegExp('function ' + name + '\\('));
  assert.match(css, /\.ovs-sound/); assert.match(css, /@media\(max-width:600px\)/);
  assert.doesNotMatch(source, /new Audio\(|\.mp3|\.wav|<audio/, 'the chime is synthesised, no audio files');
});

test('alert polling starts with a cursor, chimes once per new key and respects the persisted mute toggle', async () => {
  const box = sandbox();
  assert.equal(box.context.playAlertChime(), false, 'audio stays silent until the first user interaction arms it');
  box.listeners.pointerdown(); assert.ok(vm.runInContext('OVS.alerts.audio', box.context));
  box.context.startOversightAlerts(); await tick();
  assert.deepEqual(box.requests, ['/api/alerts']); assert.equal(box.timers.at(-1).ms, 20000);
  assert.ok(box.elements.get('#alert-sound-toggle'), 'the mute toggle is added to the top bar');
  assert.equal(box.elements.get('#alert-sound-toggle')['aria-pressed'], 'false');
  box.push([{ key: 'lead:1', title: 'New lead #1' }, { key: 'order:9', title: 'New order AU-9' }]);
  await box.timers.at(-1).fn(); await tick();
  assert.equal(box.requests.at(-1), '/api/alerts?since=' + encodeURIComponent('2026-12-01T10:00:00.000Z'));
  assert.equal(box.oscillators.length, 2, 'one two-tone chime'); assert.deepEqual(box.toasts.map(t => t.m), ['New lead #1', 'New order AU-9']);
  box.push([{ key: 'lead:1', title: 'New lead #1' }]);
  await box.timers.at(-1).fn(); await tick();
  assert.equal(box.oscillators.length, 2, 'a repeated key does not chime again'); assert.equal(box.toasts.length, 2);
  assert.equal(box.requests.at(-1), '/api/alerts?since=' + encodeURIComponent('2026-12-01T10:05:00.000Z'));
  box.elements.get('#alert-sound-toggle').onclick();
  assert.equal(box.store.get('auapw.alertSound.muted'), '1'); assert.equal(box.elements.get('#alert-sound-toggle')['aria-pressed'], 'true');
  box.push(Array.from({ length: 5 }, (_, i) => ({ key: 'message:' + i, title: 'New message ' + i })));
  await box.timers.at(-1).fn(); await tick();
  assert.equal(box.oscillators.length, 2, 'muted: no sound'); assert.deepEqual(box.toasts.slice(2).map(t => t.m), ['New message 0', 'New message 1', 'New message 2', '2 more new items arrived.']);
  box.context.stopOversightAlerts();
  const before = box.timers.length; await box.timers.at(-1).fn(); await tick();
  assert.equal(box.timers.length, before, 'a stopped poller never reschedules');
});

test('muted state persists across sessions and alerts stay off without oversight access', async () => {
  const muted = sandbox({ muted: true }); muted.listeners.keydown();
  assert.equal(muted.context.playAlertChime(), false);
  muted.context.startOversightAlerts(); await tick();
  assert.equal(muted.elements.get('#alert-sound-toggle')['aria-pressed'], 'true');
  const none = sandbox({ meta: { canRead: false, alerts: false } });
  none.context.startOversightAlerts(); await tick();
  assert.deepEqual(none.requests, []);
  await none.context.renderOversightWorkspace({ view: 'me', requestId: 1 });
  assert.match(none.page.innerHTML, /not available/);
});

test('my work escapes record data and team view is withheld from agents', async () => {
  const box = sandbox();
  box.context.api = async path => {
    if (path === '/api/oversight/me') return { teams: ['sales'], managedTeams: [], counts: { leadsOpen: 1, leadsUnreviewed: 1, ordersOpen: 0, orders: 0, handoffs: 0, followups: 1, overdueFollowups: 1, todayActions: 3 }, records: [{ module: 'leads', record_id: '<img src=x>', status: 'unreviewed', updated_at: '2026-12-01T10:00:00Z' }], handoffs: [], followups: [{ module: 'leads', record_id: 'L1', kind: 'call', title: '<b>Call</b>', due_at: '2026-12-01T10:00:00Z', overdue: true }], activity: { byAction: [{ action: 'note_added', count: 3 }] } };
    throw new Error('unexpected');
  };
  await box.context.renderOversightWorkspace({ view: 'me', requestId: 1 });
  assert.doesNotMatch(box.page.innerHTML, /<img src=x>|<b>Call<\/b>/);
  assert.match(box.page.innerHTML, /&lt;img src=x&gt;/); assert.match(box.page.innerHTML, /Overdue/); assert.match(box.page.innerHTML, /My work/);
  assert.doesNotMatch(box.page.innerHTML, /data-route="oversight\/team"/, 'agents do not get the My team tab');
  await box.context.renderOversightWorkspace({ view: 'team', requestId: 1 });
  assert.match(box.page.innerHTML, /Not a team manager/);
});

test('coaching for your own stage moves is handed to the team AI voice and never chimes', async () => {
  const box = sandbox(), coached = [];
  box.listeners.pointerdown(); box.context.startOversightAlerts(); await tick();
  box.context.voiceCoach = item => { coached.push(item.key); return { spoken: true }; };
  box.push([{ key: 'coaching:p-1', kind: 'coaching', module: 'leads', recordId: '4821', toStage: 'quote_sent', outcome: 'warning', codes: ['vin_missing'], title: 'Check this stage move on lead 4821' }]);
  await box.timers.at(-1).fn(); await tick();
  assert.deepEqual(coached, ['coaching:p-1']); assert.equal(box.oscillators.length, 0, 'no ding for coaching'); assert.equal(box.toasts.length, 0, 'spoken coaching needs no extra toast');
  delete box.context.voiceCoach;
  box.push([{ key: 'coaching:p-2', kind: 'coaching', title: 'Check this stage move on lead 12' }, { key: 'lead:5', title: 'New lead #5' }]);
  await box.timers.at(-1).fn(); await tick();
  assert.deepEqual(box.toasts.map(t => t.m), ['Check this stage move on lead 12', 'New lead #5'], 'without the voice module coaching still appears in words');
  assert.equal(box.oscillators.length, 2, 'new work still chimes once');
});

test('the leads board shows each stage column, escapes lead data and marks the manager check for agents', async () => {
  const box = sandbox();
  box.context.document.querySelectorAll = () => [];
  box.context.api = async path => {
    box.requests.push(path);
    if (path === '/api/pipeline/board?scope=all') return { stages: [{ key: 'new', label: 'New' }, { key: 'negotiating', label: 'Negotiating' }], approvalStages: ['negotiating'], isManager: false, stagesReady: true, shown: 1, total: 1, limitedToAssigned: false,
      columns: [{ key: 'new', label: 'New', cards: [{ id: 'L1', name: '<img src=x>', part: 'Engine', vehicle: '2015 Toyota Camry', owner: 'Fixture Agent', ownerId: 'agent-1', stage: 'new', revision: 0, pendingApproval: true, canMove: true }] }, { key: 'negotiating', label: 'Negotiating', cards: [] }] };
    throw new Error('unexpected ' + path);
  };
  await box.context.renderOversightWorkspace({ view: 'board', requestId: 1 });
  const html = box.page.innerHTML;
  assert.doesNotMatch(html, /<img src=x>/); assert.match(html, /&lt;img src=x&gt;/);
  assert.match(html, /Leads board/); assert.match(html, /board-column/); assert.match(html, /Waiting for a manager/);
  assert.match(html, /Negotiating \(manager check\)/); assert.match(html, /No leads/);
  assert.match(html, /data-board-scope="mine"/);
});
