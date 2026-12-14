import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';
import { SUGGESTION_NOTICE } from '../src/pipeline.js';

const source = readFileSync(new URL('../src/pipeline-ui.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/pipeline-ui.css', import.meta.url), 'utf8');
const template = readFileSync(new URL('../src/ui.html', import.meta.url), 'utf8');
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function view(overrides = {}) {
  return {
    module: 'leads', id: 'lead-1', ownerTeam: 'sales', ownerTeamLabel: 'Sales',
    stage: { key: 'contacted', label: 'Contacted', team: 'sales', revision: 3, derived: false },
    stages: [
      { key: 'new', label: 'New', team: 'sales', allowed: true }, { key: 'contacted', label: 'Contacted', team: 'sales', allowed: false },
      { key: 'quote_sent', label: 'Quote sent', team: 'sales', allowed: true }, { key: 'follow_up', label: 'Follow-up', team: 'sales', allowed: true },
      { key: 'won', label: 'Won', team: 'sales', allowed: true }, { key: 'lost', label: 'Lost', team: 'sales', allowed: true }
    ],
    assignment: { teamLabel: 'Sales', presenceReady: true, owner: { id: 'agent-1', name: 'Fixture <Agent>', online: true }, members: [{ id: 'agent-1', name: 'Fixture <Agent>', online: true, isManager: false }, { id: 'mgr-1', name: 'Fixture Manager', online: false, isManager: true }] },
    chain: { started: false, active: null, steps: [{ team: 'sales', teamLabel: 'Sales', status: 'not_started' }, { team: 'support', teamLabel: 'Support', status: 'not_started' }, { team: 'buying', teamLabel: 'Buying', status: 'not_started' }, { team: 'shipping', teamLabel: 'Shipping', status: 'not_started' }] },
    permissions: { canAct: true, canAdvance: false, canReassign: false, isManager: false },
    tags: { revision: 2, selected: ['vin_requested'], options: [{ key: 'called_customer', label: 'Called customer' }, { key: 'vin_requested', label: 'VIN requested' }, { key: 'quote_sent', label: 'Quote sent' }] },
    suggestion: { notice: SUGGESTION_NOTICE, missing: ['VIN not received'], nextAction: { text: 'Request the VIN <now>', source: 'rules' }, draft: { text: 'Hi, could you share your VIN?', source: 'template' }, priceHint: { available: true, lowCents: 90000, highCents: 150000, medianCents: 120000, currency: 'USD', basis: '2 past paid orders' }, ai: { status: 'queued', jobId: 'job-1' } },
    ...overrides
  };
}

function sandbox(responses = {}, extra = {}) {
  const requests = [], toasts = [], timers = [];
  const state = { type: 'record', module: 'leads', id: 'lead-1', tab: 'overview', data: { record: { id: 'lead-1', part_description: 'Engine', make: 'Toyota', year: '2015' }, activity: [] } };
  const select = { value: 'mgr-1' };
  const context = {
    S: { drawer: state }, renders: 0,
    esc: escape, human: v => String(v).replace(/_/g, ' '), icon: n => `<i data-icon="${n}"></i>`, empty: t => `<div class="empty">${escape(t)}</div>`,
    cell: (row, c) => escape(row[c.key]), timeline: rows => `<ol>${rows.length}</ol>`, toast: (m, e) => toasts.push({ m, e: !!e }),
    $: selector => selector === '#pipe-reassign' ? select : null,
    renderRecordDrawer() { context.renders++; },
    api: async (path, options = {}) => { requests.push({ path, ...options }); const handler = responses[path.split('?')[0]]; if (!handler) throw new Error('unexpected ' + path); return handler(path, options); },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: () => {},
    crypto: { randomUUID: () => '11111111-1111-4111-8111-111111111111' }, Intl, JSON, Date, Math, Number, String, Set, Map, Promise, Array, Object, URLSearchParams, encodeURIComponent,
    ...extra
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  return { context, state, requests, toasts, timers };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('the template, build and package include the pipeline UI and wire it into the record drawer', () => {
  assert.match(template, /__PIPELINE_UI_STYLES__/); assert.match(template, /__PIPELINE_UI_CODE__/);
  assert.match(template, /function recordTabList\(module\)/);
  assert.match(template, /pipelineRecordHTML\(state\)/); assert.match(template, /pipelineTabBody\(state,tab\)/); assert.match(template, /pipelineActivityExtras\(state\)/);
  assert.match(template, /loadPipelineRecord\(active\)/); assert.match(template, /data-pipeline-action\]/); assert.match(template, /clearPipelineSession\(\)/);
  const build = readFileSync(new URL('../scripts/build.mjs', import.meta.url), 'utf8');
  assert.match(build, /\['pipeline','PIPELINE'\]/); assert.match(build, /\|PIPELINE\|OVERSIGHT\)_UI_/);
  const pack = readFileSync(new URL('../scripts/package-upload.mjs', import.meta.url), 'utf8');
  for (const name of ["'pipeline.js'", "'src/pipeline-ui.js'", "'src/pipeline-ui.css'", "'pipeline-schema.sql'"]) assert.ok(pack.includes(name), name);
  if (existsSync(new URL('../src/ui.js', import.meta.url))) { const built = readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8'); assert.doesNotMatch(built, /__PIPELINE_UI_(?:CODE|STYLES)__/); assert.match(built, /function pipelineRecordHTML\(/); assert.match(built, /\.pipe-stages/); }
  for (const name of ['pipelineTabs', 'loadPipelineRecord', 'pipelineRecordHTML', 'pipelineTabBody', 'handlePipelineAction', 'clearPipelineSession']) assert.match(source, new RegExp('function ' + name + '\\('));
  assert.match(css, /\.pipe-stages/); assert.match(css, /\.pipe-dot\.is-online/); assert.match(css, /@media/);
  assert.doesNotMatch(source, /innerHTML\s*=|fetch\(/, 'rendering goes through templates and requests through api()');
});

test('leads and orders get the grouped tabs; other modules keep the original record tabs', () => {
  const { context } = sandbox();
  assert.deepEqual(JSON.parse(JSON.stringify(context.pipelineTabs('leads'))).map(t => t[1]), ['Overview', 'Activity', 'Emails', 'Quote', 'AUAPW assistant']);
  assert.deepEqual(JSON.parse(JSON.stringify(context.pipelineTabs('orders'))).map(t => t[0]), ['overview', 'activity', 'emails', 'quote', 'ai']);
  assert.deepEqual(JSON.parse(JSON.stringify(context.pipelineTabs('tickets'))).map(t => t[0]), ['overview', 'activity', 'ai']);
  assert.ok(!JSON.stringify(context.pipelineTabs('leads')).includes('files'), 'no Files tab without an attachment source');
});

test('the record panel renders the stage bar, assignment card, chain, tags and labelled AI suggestion with escaping', () => {
  const { context, state } = sandbox();
  assert.match(context.pipelineRecordHTML(state), /aria-busy="true"/);
  state.pipeline = { view: view(), loading: false };
  const html = context.pipelineRecordHTML(state);
  assert.equal((html.match(/data-pipeline-action="stage"/g) || []).length, 6);
  assert.match(html, /aria-current="step"[^>]*>|aria-current="step"/); assert.match(html, /class="pipe-stage is-done"[^>]*data-stage="new"/);
  assert.match(html, /data-stage="contacted" disabled/);
  assert.match(html, /Fixture &lt;Agent&gt;/); assert.doesNotMatch(html, /Fixture <Agent>/);
  assert.match(html, /pipe-dot is-online/); assert.match(html, /pipe-dot is-offline/);
  assert.match(html, /Starts when the lead is won\./);
  assert.match(html, /data-tag="vin_requested" aria-pressed="true"/); assert.match(html, /data-tag="called_customer" aria-pressed="false"/);
  assert.ok(html.includes(escape(SUGGESTION_NOTICE)), 'the AI card carries the review notice');
  assert.equal(SUGGESTION_NOTICE, 'AI suggestion — review before using');
  assert.match(html, /Request the VIN &lt;now&gt;/); assert.match(html, /\$900\.00 – \$1,500\.00/);
  assert.doesNotMatch(html, /id="pipe-reassign"/, 'agents without manager rights get no reassign control');
  state.pipeline.view = view({ permissions: { canAct: true, canAdvance: true, canReassign: true, isManager: true }, chain: { started: true, active: 'support', steps: [{ team: 'sales', teamLabel: 'Sales', status: 'done' }, { team: 'support', teamLabel: 'Support', status: 'queued' }, { team: 'buying', teamLabel: 'Buying', status: 'waiting' }, { team: 'shipping', teamLabel: 'Shipping', status: 'waiting' }] } });
  const manager = context.pipelineRecordHTML(state);
  assert.match(manager, /id="pipe-reassign"/); assert.match(manager, /data-pipeline-action="reassign"/); assert.match(manager, /Mark Support step done/);
  state.pipeline = { view: null, loading: false, error: 'Pipeline storage is unavailable.' };
  assert.match(context.pipelineRecordHTML(state), /data-pipeline-action="reload"/);
  state.module = 'tickets'; assert.equal(context.pipelineRecordHTML(state), '');
});

test('emails and quote tabs reuse the record data, the suggestion draft and the price hint', () => {
  const { context, state } = sandbox();
  state.pipeline = { view: view(), loading: false };
  state.data.activity = [{ action: 'crm_followup_logged', detail: 'Email sent' }, { action: 'note_added', detail: 'Called' }];
  const emails = context.pipelineTabBody(state, 'emails');
  assert.match(emails, /Nothing is sent from this workspace/); assert.match(emails, /<ol>1<\/ol>/); assert.match(emails, /could you share your VIN/);
  const quote = context.pipelineTabBody(state, 'quote');
  assert.match(quote, /Part requested/); assert.match(quote, /Toyota/); assert.match(quote, /Not yet tagged as Quote sent/); assert.match(quote, /Price hint/);
  assert.equal(context.pipelineTabBody(state, 'overview'), '');
});

test('a stage click previews the pre-check, then confirm posts the revisioned change with acknowledgement', async () => {
  const warning = { allowed: true, outcome: 'warning', toStage: 'quote_sent', findings: [{ code: 'vin_missing', severity: 'warning', message: 'No VIN is recorded.' }] };
  const saved = view({ stage: { key: 'quote_sent', label: 'Quote sent', team: 'sales', revision: 4, derived: false } });
  const box = sandbox({
    '/api/pipeline/records/leads/lead-1/precheck': () => warning,
    '/api/pipeline/actions': () => ({ ok: true, applied: true, view: saved, assigned: null }),
    '/api/pipeline/records/leads/lead-1': () => saved,
    '/api/pipeline/suggestions': () => ({ suggestion: saved.suggestion })
  });
  box.state.pipeline = { view: view(), loading: false };
  await box.context.handlePipelineAction({ dataset: { pipelineAction: 'stage', stage: 'quote_sent' }, disabled: false });
  assert.equal(box.requests[0].path, '/api/pipeline/records/leads/lead-1/precheck?action=set_stage&stage=quote_sent');
  const panel = box.context.pipelineRecordHTML(box.state);
  assert.match(panel, /Acknowledge and continue/); assert.match(panel, /No VIN is recorded\./);
  await box.context.handlePipelineAction({ dataset: { pipelineAction: 'confirm' } });
  const post = box.requests.find(r => r.path === '/api/pipeline/actions');
  assert.equal(post.method, 'POST');
  assert.deepEqual(JSON.parse(JSON.stringify(post.body)), { action: 'set_stage', requestId: '11111111-1111-4111-8111-111111111111', module: 'leads', recordId: 'lead-1', expectedRevision: 3, acknowledgeWarnings: true, stage: 'quote_sent' });
  assert.equal(box.state.pipeline.precheck, null); assert.equal(box.state.pipeline.view.stage.key, 'quote_sent');
  assert.equal(box.toasts.at(-1).m, 'Stage saved.');
});

test('a server-side block keeps the panel open with the findings, and tag toggles send the revisioned tag set', async () => {
  const blocked = Object.assign(new Error('Blocked by a work rule.'), { status: 409, data: { precheck: { outcome: 'block', findings: [{ code: 'card_number_in_notes', severity: 'block', message: 'A card number appears in the notes.' }] } } });
  const box = sandbox({
    '/api/pipeline/records/leads/lead-1/precheck': () => ({ allowed: true, outcome: 'pass', toStage: 'follow_up', findings: [] }),
    '/api/pipeline/actions': () => { throw blocked; },
    '/api/pipeline/tags': (_p, o) => ({ tags: { ...view().tags, revision: 3, selected: o.body.tags } })
  });
  box.state.pipeline = { view: view(), loading: false };
  await box.context.handlePipelineAction({ dataset: { pipelineAction: 'stage', stage: 'follow_up' }, disabled: false });
  await box.context.handlePipelineAction({ dataset: { pipelineAction: 'confirm' } });
  const panel = box.context.pipelineRecordHTML(box.state);
  assert.match(panel, /Blocked by a work rule/); assert.match(panel, /A card number appears in the notes\./); assert.doesNotMatch(panel, /Confirm change|Acknowledge and continue/);
  await box.context.handlePipelineAction({ dataset: { pipelineAction: 'cancel-precheck' } });
  assert.equal(box.state.pipeline.precheck, null);
  await box.context.handlePipelineAction({ dataset: { pipelineAction: 'tag', tag: 'called_customer' } });
  const tags = box.requests.find(r => r.path === '/api/pipeline/tags');
  assert.deepEqual(JSON.parse(JSON.stringify(tags.body.tags)).sort(), ['called_customer', 'vin_requested']); assert.equal(tags.body.expectedRevision, 2);
  assert.equal(box.state.pipeline.view.tags.revision, 3);
});

test('opening a record loads the pipeline, requests a suggestion once and polls a queued job a bounded number of times', async () => {
  const fresh = view({ suggestion: { ...view().suggestion, ai: { status: 'not_requested' } } });
  const box = sandbox({ '/api/pipeline/records/leads/lead-1': () => fresh, '/api/pipeline/suggestions': () => ({ suggestion: view().suggestion }) });
  await box.context.loadPipelineRecord(box.state);
  assert.deepEqual(box.requests.map(r => r.path), ['/api/pipeline/records/leads/lead-1', '/api/part-prices?module=leads&recordId=lead-1', '/api/pipeline/records/leads/lead-1/help?q=', '/api/pipeline/suggestions']);
  assert.equal(box.timers.length, 1); assert.equal(box.timers[0].ms, 8000);
  box.context.clearPipelineSession();
  await box.timers[0].fn(); await tick();
  assert.equal(box.requests.length, 4, 'signing out stops polling');
  box.state.module = 'tickets'; await box.context.loadPipelineRecord(box.state); assert.equal(box.requests.length, 4);
});

test('the reassign picker keeps the chosen person across re-renders until the reassignment is saved', async () => {
  const listeners = {};
  const document = { addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); } };
  const members = [{ id: 'agent-1', name: 'Fixture Agent', online: true, isManager: false }, { id: 'agent-2', name: 'Fixture Second', online: false, isManager: false }, { id: 'mgr-1', name: 'Fixture Manager', online: false, isManager: true }];
  const reassignable = () => view({ assignment: { teamLabel: 'Sales', presenceReady: true, owner: members[0], members }, permissions: { canAct: true, canAdvance: false, canReassign: true, isManager: true } });
  const box = sandbox({ '/api/pipeline/actions': () => ({ view: reassignable() }) }, { document });
  const selected = html => html.match(/<option value="([^"]+)" selected>/)?.[1];
  box.state.pipeline = { view: reassignable(), loading: false };
  assert.equal(selected(box.context.pipelineRecordHTML(box.state)), 'agent-1', 'the current owner is preselected');
  for (const fn of listeners.change || []) fn({ target: { id: 'pipe-reassign', value: 'agent-2' } });
  assert.equal(selected(box.context.pipelineRecordHTML(box.state)), 'agent-2', 'a re-render (presence, refresh) keeps the pick');
  for (const fn of listeners.change || []) fn({ target: { id: 'something-else', value: 'mgr-1' } });
  assert.equal(selected(box.context.pipelineRecordHTML(box.state)), 'agent-2', 'other selects do not change the pick');
  box.state.pipeReassign = 'someone-who-left';
  assert.equal(selected(box.context.pipelineRecordHTML(box.state)), 'agent-1', 'a pick that is no longer a member falls back to the owner');
  box.state.pipeReassign = 'mgr-1';
  await box.context.handlePipelineAction({ dataset: { pipelineAction: 'reassign' }, disabled: false }); await tick();
  assert.equal(box.requests.at(-1)?.body?.userId, 'mgr-1');
  assert.equal(box.state.pipeReassign, null, 'a saved reassignment clears the remembered pick');
});

test('the record panel offers a call-back reminder and a Car-Part.com price card that only saves what the agent types', async () => {
  const saved = { prices: [{ id: 'pp1', priceCents: 85000, seller: 'Fixture <Yard>', miles: 64000, grade: 'A', note: '', source: 'car-part.com', by: 'Fixture Agent' }] };
  const box = sandbox({ '/api/crm/followups': () => ({ ok: true }), '/api/part-prices': (_p, o) => (o.method === 'POST' ? saved : { prices: [] }), '/api/pipeline/records/leads/lead-1': () => view() });
  box.state.pipeline = { view: view({ vehicle: { year: '2015', make: 'Toyota', model: 'Camry', part: 'Engine' } }), loading: false };
  const panel = box.context.pipelineRecordHTML(box.state);
  assert.match(panel, /Call back reminder/); assert.match(panel, /data-when="tomorrow"/); assert.match(panel, /id="pipe-remind-at"/);
  assert.match(panel, /href="https:\/\/www\.car-part\.com\/" target="_blank" rel="noopener noreferrer"/);
  assert.match(panel, /2015 Toyota Camry Engine/);
  const before = Date.now();
  await box.context.handlePipelineAction({ dataset: { pipelineAction: 'remind', when: 'tomorrow' } });
  const remind = box.requests.find(r => r.path === '/api/crm/followups');
  assert.equal(remind.method, 'POST'); assert.equal(remind.body.action, 'create'); assert.equal(remind.body.kind, 'call');
  assert.equal(remind.body.module, 'leads'); assert.equal(remind.body.recordId, 'lead-1'); assert.match(remind.body.title, /Call back lead lead-1/);
  const due = Date.parse(remind.body.dueAt); assert.ok(due >= before + 24 * 3600e3 - 1000 && due <= Date.now() + 24 * 3600e3 + 1000);
  assert.match(box.context.pipelineRecordHTML(box.state), /Reminder set for/);
  // A custom time in the past is refused without a request.
  box.state.pipeWork.remindAt = '2000-01-01T10:00';
  const count = box.requests.length;
  await box.context.handlePipelineAction({ dataset: { pipelineAction: 'remind', when: 'custom' } });
  assert.equal(box.requests.length, count); assert.equal(box.toasts.at(-1).e, true);
  // Saving a price needs a seller and an amount, then shows the list cheapest first.
  await box.context.handlePipelineAction({ dataset: { pipelineAction: 'price-save' } });
  assert.equal(box.requests.length, count); assert.match(box.toasts.at(-1).m, /seller and the price/);
  Object.assign(box.state.pipeWork, { seller: 'Fixture <Yard>', price: '850', miles: '64000', grade: 'A' });
  await box.context.handlePipelineAction({ dataset: { pipelineAction: 'price-save' } });
  const post = box.requests.find(r => r.path === '/api/part-prices' && r.method === 'POST');
  assert.deepEqual(JSON.parse(JSON.stringify(post.body)), { action: 'create', requestId: '11111111-1111-4111-8111-111111111111', module: 'leads', recordId: 'lead-1', source: 'car-part.com', seller: 'Fixture <Yard>', price: '850', miles: '64000', grade: 'A' });
  const after = box.context.pipelineRecordHTML(box.state);
  assert.match(after, /Best \$850/); assert.match(after, /Fixture &lt;Yard&gt;/); assert.doesNotMatch(after, /Fixture <Yard>/);
  assert.equal(box.state.pipeWork.seller, '');
});

test('managers see a new-tag box and the custom tag is added for everyone; agents do not', async () => {
  const options = [...view().tags.options, { key: 'c_waiting_photos_abc123', label: 'Waiting for photos', custom: true }];
  const box = sandbox({ '/api/pipeline/tag-options': () => ({ options }) }, { $: sel => (sel === '#pipe-new-tag' ? { value: 'Waiting for photos' } : null) });
  box.state.pipeline = { view: view(), loading: false };
  assert.doesNotMatch(box.context.pipelineRecordHTML(box.state), /pipe-new-tag/);
  box.state.pipeline.view.tags.canManage = true;
  assert.match(box.context.pipelineRecordHTML(box.state), /id="pipe-new-tag"/);
  await box.context.handlePipelineAction({ dataset: { pipelineAction: 'new-tag' } });
  const req = box.requests.find(r => r.path === '/api/pipeline/tag-options');
  assert.equal(req.body.action, 'create'); assert.equal(req.body.label, 'Waiting for photos');
  assert.match(box.context.pipelineRecordHTML(box.state), /is-custom[^>]*>[^<]*Waiting for photos|Waiting for photos/);
});
