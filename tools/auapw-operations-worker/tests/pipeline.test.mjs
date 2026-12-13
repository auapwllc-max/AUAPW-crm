import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { SOURCE_COLUMNS } from '../src/schema.js';
import { saveTeamSettings, getTeamSettings, getAlerts, getMyWork } from '../src/oversight.js';
import { processJobs, enqueueJob } from '../src/ai.js';
import {
  LEAD_STAGES, ORDER_STAGES, RECORD_TAGS, SUGGESTION_NOTICE, chainPlan, containsCardNumber, mentionedDiscount, runPrechecks,
  getPipelineRecord, previewPrecheck, mutatePipeline, savePipelineTags, requestSuggestion, linkScheduledSuggestion,
  startPaidOrderChains, assignQueuedSteps, suggestionSnapshot, pipelineMeta, mutateTagOptions, tagOptions
} from '../src/pipeline.js';
import { mutatePartPrice, listPartPrices, priceCents } from '../src/part-prices.js';

const ADMIN = { id: 'pipe-admin', name: 'Fixture Admin', role: 'admin', is_active: 1 };
const SALES_MGR = { id: 'pipe-sales-manager', name: 'Fixture Sales Manager', role: 'manager', is_active: 1 };
const SUPPORT_MGR = { id: 'pipe-support-manager', name: 'Fixture Support Manager', role: 'manager', is_active: 1 };
const BS_MGR = { id: 'pipe-bs-manager', name: 'Fixture Buying Manager', role: 'staff', is_active: 1 };
const SALES_A = { id: 'pipe-sales-a', name: 'Fixture Sales A', role: 'sales', is_active: 1 };
const SALES_B = { id: 'pipe-sales-b', name: 'Fixture Sales B', role: 'sales', is_active: 1 };
const SUPPORT_A = { id: 'pipe-support-a', name: 'Fixture Support A', role: 'staff', is_active: 1 };
const BUY_A = { id: 'pipe-buy-a', name: 'Fixture Buying A', role: 'staff', is_active: 1 };
const SHIP_A = { id: 'pipe-ship-a', name: 'Fixture Shipping A', role: 'staff', is_active: 1 };
const PEOPLE = [ADMIN, SALES_MGR, SUPPORT_MGR, BS_MGR, SALES_A, SALES_B, SUPPORT_A, BUY_A, SHIP_A];
const VIN = '1HGCM82633A004352', EMAIL = 'customer@example.invalid', CARD = '4111 1111 1111 1111';
const SCHEMAS = ['schema.sql', 'ai-schema.sql', 'manual-records-schema.sql', 'knowledge-schema.sql', 'routing-schema.sql', 'crm-schema.sql', 'collaboration-schema.sql', 'oversight-schema.sql', 'pipeline-schema.sql', 'worktools-schema.sql'];
const sourceTime = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString().replace('T', ' ').slice(0, 19);

function fixture(t, { ai } = {}) {
  const source = new DatabaseSync(':memory:'), ops = new DatabaseSync(':memory:');
  t.after(() => { source.close(); ops.close(); });
  for (const [table, columns] of Object.entries(SOURCE_COLUMNS)) source.exec(`CREATE TABLE "${table}" (${columns.map(c => '"' + c.key + '" ' + (c.sqlType || 'TEXT')).join(',')})`);
  source.exec('CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT)');
  for (const file of SCHEMAS) ops.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  const insert = (table, row) => { const k = Object.keys(row); source.prepare(`INSERT INTO "${table}" (${k.map(x => '"' + x + '"').join(',')}) VALUES(${k.map(() => '?').join(',')})`).run(...Object.values(row)); };
  for (const p of PEOPLE) insert('users', { ...p, email: p.id + '@example.invalid', must_change_password: 0, totp_enabled: 1 });
  const created = sourceTime(-3600000);
  insert('parts_requests', { id: 'lead-1', name: 'Fixture Customer', email: EMAIL, phone: '5550100', make: 'Toyota', model: 'Camry', year: '2015', vin: '', zip: '', part_type: 'Engine', part_description: 'Engine assembly', status: 'new', created_at: created, updated_at: created });
  insert('parts_requests', { id: 'lead-2', name: 'Fixture Customer', email: EMAIL, make: 'Honda', model: 'Civic', year: '2012', vin: VIN, zip: '30301', part_type: 'Transmission', status: 'new', created_at: sourceTime(), updated_at: sourceTime() });
  insert('orders', { id: 'order-1', order_number: 'A-1', email: EMAIL, status: 'paid', payment_status: 'paid', currency: 'USD', subtotal_cents: 150000, total_cents: 150000, ship_postal: '30301', created_at: created, paid_at: created });
  insert('order_items', { id: 'item-1', order_id: 'order-1', name: 'Toyota Camry Engine 2.5L', unit_cents: 150000, qty: 1, line_cents: 150000 });
  insert('orders', { id: 'order-old', order_number: 'A-0', status: 'paid', payment_status: 'paid', created_at: created, paid_at: created });
  insert('order_items', { id: 'item-0', order_id: 'order-old', name: 'Toyota Corolla Engine', unit_cents: 90000, qty: 1, line_cents: 90000 });
  const queued = [];
  const bind = (db, name) => ({
    prepare(query) {
      const bound = values => ({
        bind: (...params) => bound(params),
        async first() { return db.prepare(query).get(...values) || null; },
        async all() { return { results: db.prepare(query).all(...values) }; },
        async run() { if (name === 'READ') throw new Error('Source writes are forbidden'); return { meta: { changes: db.prepare(query).run(...values).changes } }; },
        _exec() { if (name === 'READ') throw new Error('Source writes are forbidden'); return db.prepare(query).run(...values); }
      });
      return bound([]);
    },
    async batch(statements) { db.exec('BEGIN IMMEDIATE'); try { for (const s of statements) s._exec(); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; } return statements.map(() => ({ success: true })); }
  });
  const calls = { model: 0 };
  const env = { OPS: bind(ops, 'OPS'), READ: bind(source, 'READ'), AI_QUEUE: { async send(v) { queued.push(v); } } };
  if (ai !== false) env.AI = { async run(_model, input) { calls.model++; calls.last = input; const context = JSON.parse(input.messages[1].content); return { response: { summary: 'Synthetic summary', suggestions: ['Ask the customer for the VIN today.'], draft: 'Hi, could you share your VIN?\nThanks.', evidence: ['record.current_stage', ...(context.knowledge?.length ? ['knowledge.0.content'] : [])], limitations: ['Synthetic fixture.'] }, usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }; } };
  return { env, ops, source, insert, queued, calls };
}
const live = user => async () => user;
const rid = () => crypto.randomUUID();
async function rejects(promise, status, code) { await assert.rejects(promise, error => { assert.equal(error.status, status, error.message); if (code) assert.equal(error.code, code); return true; }); }
async function teams(f) {
  const settings = await getTeamSettings(f.env, ADMIN);
  await saveTeamSettings(f.env, ADMIN, { requestId: rid(), expectedRevision: settings.revision, members: [
    { userId: SALES_MGR.id, assignment: 'sales_manager' }, { userId: SUPPORT_MGR.id, assignment: 'support_manager' }, { userId: BS_MGR.id, assignment: 'buying_shipping_manager' },
    { userId: SALES_A.id, assignment: 'sales_agent' }, { userId: SALES_B.id, assignment: 'sales_agent' }, { userId: SUPPORT_A.id, assignment: 'support_agent' },
    { userId: BUY_A.id, assignment: 'buying_agent' }, { userId: SHIP_A.id, assignment: 'shipping_agent' }
  ] }, { verifySession: live(ADMIN) });
}
function available(f, user, on = true) {
  const lease = new Date(Date.now() + (on ? 300000 : -1000)).toISOString();
  f.ops.prepare("INSERT INTO ops_work_availability(user_id,user_role,available,revision,last_request_id,heartbeat_at,lease_expires_at,updated_at) VALUES(?,?,?,1,'r',?,?,?) ON CONFLICT(user_id) DO UPDATE SET available=excluded.available,lease_expires_at=excluded.lease_expires_at")
    .run(user.id, user.role, on ? 1 : 0, new Date().toISOString(), lease, new Date().toISOString());
  f.ops.prepare('INSERT INTO ops_staff_presence(user_id,user_role,heartbeat_at,lease_expires_at) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET lease_expires_at=excluded.lease_expires_at').run(user.id, user.role, new Date().toISOString(), lease);
}
const assignRecord = (f, module, id, owner) => f.ops.prepare("INSERT INTO record_state(module,record_id,assigned_to) VALUES(?,?,?) ON CONFLICT(module,record_id) DO UPDATE SET assigned_to=excluded.assigned_to").run(module, id, owner);
const change = (f, user, body) => mutatePipeline(f.env, user, { requestId: rid(), ...body }, { verifySession: live(user) });
const steps = (f, module, id) => Object.fromEntries(f.ops.prepare('SELECT team,status,assigned_to FROM ops_handoff_steps WHERE module=? AND record_id=? ORDER BY position').all(module, id).map(r => [r.team, r.status + (r.assigned_to ? ':' + r.assigned_to : '')]));
const events = (f, action) => f.ops.prepare('SELECT * FROM events WHERE action=?').all(action);

test('pipeline schema is additive, constrains stages and teams, allows shipping steps and is safe to re-apply', t => {
  const f = fixture(t);
  f.ops.exec(readFileSync(new URL('../pipeline-schema.sql', import.meta.url), 'utf8'));
  const tables = f.ops.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('ops_pipeline_config','ops_record_stages','ops_record_tags','ops_handoff_steps','ops_record_suggestions','ops_stage_prechecks') ORDER BY name").all().map(r => r.name);
  assert.equal(tables.length, 6);
  assert.equal(f.ops.prepare('SELECT COUNT(*) n FROM ops_pipeline_config').get().n, 1);
  assert.throws(() => f.ops.prepare("INSERT INTO ops_record_stages VALUES('leads','x','invented','sales',1,'r','u','',' ','t')").run());
  assert.throws(() => f.ops.prepare("INSERT INTO ops_record_stages VALUES('tickets','x','new','sales',1,'r','u','','t','t')").run());
  f.ops.prepare("INSERT INTO ops_handoff_steps(id,module,record_id,team,position,status,last_request_id,created_at,updated_at) VALUES('a','orders','x','shipping',4,'queued','r','t','t')").run();
  assert.throws(() => f.ops.prepare("INSERT INTO ops_stage_prechecks(id,request_id,module,record_id,actor_id,actor_role,action,outcome,created_at) VALUES('p','q','leads','x','a','sales','set_stage','maybe','t')").run());
  assert.deepEqual(LEAD_STAGES.map(s => s.key), ['new', 'contacted', 'quote_sent', 'negotiating', 'payment_pending', 'won', 'lost']);
  assert.deepEqual(ORDER_STAGES.map(s => s.label), ['Paid', 'Support confirming', 'Buying/sourcing', 'Ready to ship', 'Shipped', 'Delivered']);
  assert.deepEqual(RECORD_TAGS.map(s => s.label), ['Called customer', 'Payment link sent', 'VIN requested', 'Quote sent', 'Tracking added', 'Voicemail left', 'No answer', 'Call back requested', 'Customer will call us', 'Price too high', 'Not interested']);
  assert.equal(pipelineMeta(SALES_A).notice, SUGGESTION_NOTICE);
});

test('deterministic pre-checks detect card numbers, discounts, late responses and missing VIN without echoing text', () => {
  assert.equal(containsCardNumber(['Customer paid with ' + CARD]), true);
  assert.equal(containsCardNumber(['card 4111-1111-1111-1111 thanks']), true);
  assert.equal(containsCardNumber(['Order 1234567890123 and phone 555 010 0199']), false);
  assert.equal(containsCardNumber(['0000 0000 0000 0000']), false);
  assert.equal(mentionedDiscount(['Offer 15% off if they pay today']), 15);
  assert.equal(mentionedDiscount(['discount of 5 %']), 5);
  assert.equal(mentionedDiscount(['no deal']), null);
  const rules = [
    { id: 'rule-no-card-numbers', team: 'all', check_kind: 'no_card_numbers', threshold: null, enabled: 1 },
    { id: 'rule-lead-response', team: 'sales', check_kind: 'lead_response_minutes', threshold: 30, enabled: 1 },
    { id: 'rule-discount-approval', team: 'sales', check_kind: 'discount_approval_percent', threshold: 10, enabled: 1 },
    { id: 'rule-off', team: 'all', check_kind: 'no_card_numbers', threshold: null, enabled: 0 }
  ];
  const pass = runPrechecks({ module: 'leads', fromStage: 'contacted', toStage: 'payment_pending', ownerTeam: 'sales', targetTeam: 'sales', facts: { hasVin: true, hasZip: true }, rules, texts: ['Called the customer'] });
  assert.deepEqual(pass, { outcome: 'pass', findings: [] });
  const quote = runPrechecks({ module: 'leads', fromStage: 'contacted', toStage: 'quote_sent', ownerTeam: 'sales', targetTeam: 'sales', facts: { hasVin: false, hasZip: true }, rules, texts: [] });
  assert.equal(quote.outcome, 'warning'); assert.deepEqual(quote.findings.map(x => x.code), ['vin_missing']);
  const late = runPrechecks({ module: 'leads', fromStage: 'new', toStage: 'contacted', ownerTeam: 'sales', targetTeam: 'sales', facts: { hasVin: true, hasZip: true, createdAt: new Date(Date.now() - 3600000).toISOString() }, rules, texts: ['Give 20% discount'] });
  assert.deepEqual(late.findings.map(x => x.code).sort(), ['discount_over_limit', 'lead_response_late']);
  const blocked = runPrechecks({ module: 'orders', fromStage: 'paid', toStage: 'support_confirming', ownerTeam: 'support', targetTeam: 'support', facts: { paid: true }, rules, texts: ['card ' + CARD] });
  assert.equal(blocked.outcome, 'block'); assert.equal(blocked.findings[0].ruleId, 'rule-no-card-numbers');
  assert.doesNotMatch(JSON.stringify(blocked), /4111/);
  const supportOnly = runPrechecks({ module: 'orders', fromStage: 'paid', toStage: 'support_confirming', ownerTeam: 'support', targetTeam: 'support', facts: { paid: true }, rules, texts: ['Give 20% discount'] });
  assert.equal(supportOnly.outcome, 'pass', 'sales-only rules do not apply to the support team');
  assert.deepEqual(runPrechecks({ module: 'orders', fromStage: 'shipped', toStage: 'delivered', ownerTeam: 'shipping', targetTeam: 'shipping', facts: { paid: false, hasTracking: false } }).findings.map(x => x.code), ['tracking_missing', 'payment_not_confirmed']);
});

test('chain plans move work Sales -> Support -> Buying -> Shipping and can stop or complete', () => {
  const plan = (steps, team, opts) => chainPlan(steps, team, opts).map(s => s.team + ':' + s.status).join(' ');
  assert.equal(plan([], 'support'), 'sales:done support:queued buying:waiting shipping:waiting');
  const live = [{ team: 'sales', status: 'done' }, { team: 'support', status: 'assigned' }, { team: 'buying', status: 'waiting' }, { team: 'shipping', status: 'waiting' }];
  assert.equal(plan(live, 'support'), 'sales:done support:assigned buying:waiting shipping:waiting');
  assert.equal(plan(live, 'buying'), 'sales:done support:done buying:queued shipping:waiting');
  assert.equal(plan(live, 'shipping', { complete: true }), 'sales:done support:done buying:done shipping:done');
  assert.equal(plan(live, null, { stop: true }), 'sales:done support:waiting buying:waiting shipping:waiting');
});

test('lead stage changes are revisioned, audited, replay-safe and limited to the owning team and its managers', async t => {
  const f = fixture(t); await teams(f); assignRecord(f, 'leads', 'lead-1', SALES_A.id);
  const view = await getPipelineRecord(f.env, SALES_A, 'leads', 'lead-1');
  assert.deepEqual({ stage: view.stage.key, derived: view.stage.derived, revision: view.stage.revision, team: view.ownerTeam, owner: view.assignment.owner.id }, { stage: 'new', derived: true, revision: 0, team: 'sales', owner: SALES_A.id });
  assert.deepEqual(view.assignment.members.map(m => m.id).sort(), [SALES_MGR.id, SALES_A.id, SALES_B.id].sort(), 'the card lists only the current team');
  assert.equal(view.stages.find(s => s.key === 'contacted').allowed, true);
  await rejects(getPipelineRecord(f.env, SALES_A, 'tickets', 'x'), 404, 'PIPELINE_NOT_FOUND');
  const requestId = rid();
  const saved = await mutatePipeline(f.env, SALES_A, { action: 'set_stage', requestId, module: 'leads', recordId: 'lead-1', expectedRevision: 0, stage: 'contacted', acknowledgeWarnings: true }, { verifySession: live(SALES_A) });
  assert.equal(saved.applied, true); assert.equal(saved.view.stage.key, 'contacted'); assert.equal(saved.view.stage.revision, 1);
  const replay = await mutatePipeline(f.env, SALES_A, { action: 'set_stage', requestId, module: 'leads', recordId: 'lead-1', expectedRevision: 0, stage: 'contacted', acknowledgeWarnings: true }, { verifySession: live(SALES_A) });
  assert.equal(replay.replayed, true);
  assert.equal(events(f, 'pipeline_stage_changed').length, 1);
  assert.match(events(f, 'pipeline_stage_changed')[0].detail, /New → Contacted/);
  assert.doesNotMatch(JSON.stringify(f.ops.prepare('SELECT detail FROM events').all()), /customer@example|Fixture Customer|5550100/);
  await rejects(change(f, SALES_A, { action: 'set_stage', module: 'leads', recordId: 'lead-1', expectedRevision: 0, stage: 'payment_pending' }), 409, 'PIPELINE_CONFLICT');
  await rejects(change(f, SALES_B, { action: 'set_stage', module: 'leads', recordId: 'lead-1', expectedRevision: 1, stage: 'payment_pending' }), 403, 'PIPELINE_FORBIDDEN');
  await rejects(change(f, SUPPORT_A, { action: 'set_stage', module: 'leads', recordId: 'lead-1', expectedRevision: 1, stage: 'payment_pending' }), 403, 'PIPELINE_FORBIDDEN');
  await rejects(change(f, BS_MGR, { action: 'set_stage', module: 'leads', recordId: 'lead-1', expectedRevision: 1, stage: 'payment_pending' }), 403, 'PIPELINE_FORBIDDEN');
  const override = await change(f, SALES_MGR, { action: 'set_stage', module: 'leads', recordId: 'lead-1', expectedRevision: 1, stage: 'payment_pending' });
  assert.equal(override.view.stage.revision, 2);
  await rejects(mutatePipeline(f.env, SALES_A, { action: 'set_stage', requestId: rid(), module: 'leads', recordId: 'lead-1', expectedRevision: 2, stage: 'lost' }, { verifySession: live({ ...SALES_A, role: 'staff' }) }), 403, 'PIPELINE_SESSION_CHANGED');
  await rejects(mutatePipeline(f.env, SALES_A, { action: 'set_stage', requestId: rid(), module: 'leads', recordId: 'lead-1', expectedRevision: 2, stage: 'lost' }), 401, 'PIPELINE_SESSION_CHANGED');
  await rejects(change(f, SALES_A, { action: 'set_stage', module: 'leads', recordId: 'lead-1', expectedRevision: 2, stage: 'lost', extra: 1 }), 400);
  await rejects(change(f, SALES_A, { action: 'set_stage', module: 'leads', recordId: 'lead-1', expectedRevision: 2, stage: 'shipped' }), 400);
  assert.equal(f.source.prepare("SELECT status FROM parts_requests WHERE id='lead-1'").get().status, 'new', 'the source record is never written');
});

test('pre-checks block card numbers, require acknowledgement for warnings and record every outcome for Phase 3', async t => {
  const f = fixture(t); await teams(f); assignRecord(f, 'leads', 'lead-1', SALES_A.id);
  await change(f, SALES_A, { action: 'set_stage', module: 'leads', recordId: 'lead-1', expectedRevision: 0, stage: 'contacted', acknowledgeWarnings: true });
  const preview = await previewPrecheck(f.env, SALES_A, 'leads', 'lead-1', { stage: 'quote_sent' });
  assert.equal(preview.allowed, true); assert.equal(preview.outcome, 'warning'); assert.deepEqual(preview.findings.map(x => x.code), ['vin_missing', 'zip_missing']);
  assert.equal(f.ops.prepare('SELECT COUNT(*) n FROM ops_stage_prechecks').get().n, 1, 'previews are not recorded');
  const unacknowledged = await change(f, SALES_A, { action: 'set_stage', module: 'leads', recordId: 'lead-1', expectedRevision: 1, stage: 'quote_sent' });
  assert.deepEqual({ applied: unacknowledged.applied, reason: unacknowledged.reason }, { applied: false, reason: 'needs_acknowledgement' });
  const acknowledged = await change(f, SALES_A, { action: 'set_stage', module: 'leads', recordId: 'lead-1', expectedRevision: 1, stage: 'quote_sent', acknowledgeWarnings: true });
  assert.equal(acknowledged.applied, true);
  f.ops.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail) VALUES('n1',?,?,?,'note_added','leads','lead-1','recorded',?)").run(SALES_A.id, SALES_A.name, 'sales', 'Customer read card ' + CARD);
  const blocked = await change(f, SALES_A, { action: 'set_stage', module: 'leads', recordId: 'lead-1', expectedRevision: 2, stage: 'payment_pending', acknowledgeWarnings: true });
  assert.deepEqual({ applied: blocked.applied, reason: blocked.reason, outcome: blocked.precheck.outcome }, { applied: false, reason: 'blocked', outcome: 'block' });
  assert.equal((await getPipelineRecord(f.env, SALES_A, 'leads', 'lead-1')).stage.key, 'quote_sent');
  const rows = f.ops.prepare('SELECT outcome,applied,acknowledged,to_stage,findings_json FROM ops_stage_prechecks ORDER BY created_at,rowid').all().map(r => ({ ...r }));
  assert.deepEqual(rows.map(r => [r.outcome, r.applied, r.acknowledged, r.to_stage]), [['warning', 1, 1, 'contacted'], ['warning', 0, 0, 'quote_sent'], ['warning', 1, 1, 'quote_sent'], ['block', 0, 1, 'payment_pending']]);
  assert.match(rows[0].findings_json, /lead_response_late/, 'a lead first contacted an hour later is flagged by the seeded response rule');
  assert.doesNotMatch(JSON.stringify(rows), /4111/);
  assert.equal(events(f, 'pipeline_precheck_blocked').length, 1);
  assert.doesNotMatch(events(f, 'pipeline_precheck_blocked')[0].detail, /4111/);
});

test('a won lead hands off Sales -> Support -> Buying -> Shipping with auto-assignment, queueing, alerts and manager override', async t => {
  const f = fixture(t); await teams(f); assignRecord(f, 'leads', 'lead-2', SALES_A.id);
  available(f, SUPPORT_A);
  const cursor = new Date(Date.now() - 1000).toISOString();
  const won = await change(f, SALES_A, { action: 'set_stage', module: 'leads', recordId: 'lead-2', expectedRevision: 0, stage: 'won', acknowledgeWarnings: true });
  assert.deepEqual(won.assigned, { team: 'support', userId: SUPPORT_A.id, name: SUPPORT_A.name });
  assert.deepEqual(steps(f, 'leads', 'lead-2'), { sales: 'done:' + SALES_A.id, support: 'assigned:' + SUPPORT_A.id, buying: 'waiting', shipping: 'waiting' });
  assert.equal(won.view.ownerTeam, 'support'); assert.equal(won.view.assignment.owner.id, SUPPORT_A.id); assert.equal(won.view.assignment.owner.online, true);
  const alerts = await getAlerts(f.env, SUPPORT_A, cursor);
  assert.ok(alerts.alerts.some(a => a.kind === 'handoff' && a.recordId === 'lead-2' && a.title === 'Support step assigned to you'));
  assert.doesNotMatch(JSON.stringify(alerts), /customer@example|Fixture Customer/);
  assert.equal((await getMyWork(f.env, SUPPORT_A)).handoffSteps[0].record_id, 'lead-2');
  assert.equal(events(f, 'handoff_step_assigned').length, 1);
  // Sales can no longer move the lead; only the support owner (or a manager) advances it.
  await rejects(change(f, SALES_A, { action: 'advance_step', module: 'leads', recordId: 'lead-2', expectedRevision: 1 }), 403, 'PIPELINE_FORBIDDEN');
  await rejects(change(f, BUY_A, { action: 'advance_step', module: 'leads', recordId: 'lead-2', expectedRevision: 1 }), 403, 'PIPELINE_FORBIDDEN');
  const toBuying = await change(f, SUPPORT_A, { action: 'advance_step', module: 'leads', recordId: 'lead-2', expectedRevision: 1, acknowledgeWarnings: true });
  assert.equal(toBuying.assigned, null, 'no buying agent is available, so the step waits in the team queue');
  assert.deepEqual(steps(f, 'leads', 'lead-2'), { sales: 'done:' + SALES_A.id, support: 'done:' + SUPPORT_A.id, buying: 'queued', shipping: 'waiting' });
  assert.equal(toBuying.view.assignment.owner, null); assert.equal(toBuying.view.permissions.canAct, false);
  available(f, BUY_A);
  assert.deepEqual(await assignQueuedSteps(f.env), { assigned: 1, waiting: 0 });
  assert.deepEqual(steps(f, 'leads', 'lead-2').buying, 'assigned:' + BUY_A.id);
  await rejects(change(f, BUY_A, { action: 'reassign_step', module: 'leads', recordId: 'lead-2', expectedRevision: 2, userId: BS_MGR.id }), 403, 'PIPELINE_FORBIDDEN');
  await rejects(change(f, BS_MGR, { action: 'reassign_step', module: 'leads', recordId: 'lead-2', expectedRevision: 2, userId: SHIP_A.id }), 400);
  const moved = await change(f, BS_MGR, { action: 'reassign_step', module: 'leads', recordId: 'lead-2', expectedRevision: 2, userId: BS_MGR.id });
  assert.equal(moved.view.assignment.owner.id, BS_MGR.id);
  available(f, SHIP_A);
  const toShipping = await change(f, BS_MGR, { action: 'advance_step', module: 'leads', recordId: 'lead-2', expectedRevision: 3, acknowledgeWarnings: true });
  assert.equal(toShipping.assigned.userId, SHIP_A.id);
  const done = await change(f, SHIP_A, { action: 'advance_step', module: 'leads', recordId: 'lead-2', expectedRevision: 4, acknowledgeWarnings: true });
  assert.deepEqual(Object.values(steps(f, 'leads', 'lead-2')).map(s => s.split(':')[0]), ['done', 'done', 'done', 'done']);
  assert.equal(done.view.chain.active, null);
  assert.equal(events(f, 'handoff_step_reassigned').length, 1);
});

test('paid orders start the chain automatically and fulfilment stages follow team ownership', async t => {
  const f = fixture(t); await teams(f); available(f, SUPPORT_A);
  f.insert('orders', { id: 'order-new', order_number: 'A-2', status: 'paid', payment_status: 'paid', ship_postal: '30301', created_at: sourceTime(), paid_at: sourceTime(5000) });
  const started = await startPaidOrderChains(f.env);
  assert.deepEqual(started, { started: 1, skipped: 0 }, 'orders paid before activation are not bulk-started');
  assert.deepEqual(await startPaidOrderChains(f.env), { started: 0, skipped: 0 });
  assert.deepEqual(steps(f, 'orders', 'order-new'), { sales: 'done:system', support: 'assigned:' + SUPPORT_A.id, buying: 'waiting', shipping: 'waiting' });
  let view = await getPipelineRecord(f.env, SUPPORT_A, 'orders', 'order-new');
  assert.equal(view.stage.key, 'paid'); assert.equal(view.stage.revision, 1);
  assert.deepEqual(view.stages.filter(s => s.allowed).map(s => s.key), ['support_confirming', 'buying']);
  await rejects(change(f, SUPPORT_A, { action: 'set_stage', module: 'orders', recordId: 'order-new', expectedRevision: 1, stage: 'shipped' }), 403, 'PIPELINE_FORBIDDEN');
  await change(f, SUPPORT_A, { action: 'set_stage', module: 'orders', recordId: 'order-new', expectedRevision: 1, stage: 'support_confirming' });
  available(f, BUY_A);
  const buying = await change(f, SUPPORT_A, { action: 'advance_step', module: 'orders', recordId: 'order-new', expectedRevision: 2 });
  assert.equal(buying.view.stage.key, 'buying'); assert.equal(buying.assigned.userId, BUY_A.id);
  const ready = await change(f, BUY_A, { action: 'advance_step', module: 'orders', recordId: 'order-new', expectedRevision: 3 });
  assert.equal(ready.view.stage.key, 'ready_to_ship'); assert.equal(ready.view.chain.active, 'shipping');
  assert.equal(ready.view.assignment.owner, null, 'shipping waits for the manager when no agent is available');
  const managerShip = await change(f, BS_MGR, { action: 'set_stage', module: 'orders', recordId: 'order-new', expectedRevision: 4, stage: 'delivered' });
  assert.equal(managerShip.applied, false); assert.equal(managerShip.precheck.findings[0].code, 'tracking_missing');
  const delivered = await change(f, BS_MGR, { action: 'set_stage', module: 'orders', recordId: 'order-new', expectedRevision: 4, stage: 'delivered', acknowledgeWarnings: true });
  assert.equal(delivered.view.chain.active, null);
  assert.deepEqual(Object.values(steps(f, 'orders', 'order-new')).map(s => s.split(':')[0]), ['done', 'done', 'done', 'done']);
  view = await getPipelineRecord(f.env, ADMIN, 'orders', 'order-1');
  assert.equal(view.stage.key, 'paid'); assert.equal(view.stage.derived, true); assert.equal(view.chain.started, false);
});

test('tags are a fixed revisioned set that staff can edit', async t => {
  const f = fixture(t); await teams(f); assignRecord(f, 'leads', 'lead-1', SALES_A.id);
  const save = (user, body) => savePipelineTags(f.env, user, { requestId: rid(), module: 'leads', recordId: 'lead-1', ...body }, { verifySession: live(user) });
  const first = await save(SALES_A, { expectedRevision: 0, tags: ['vin_requested', 'called_customer'] });
  assert.deepEqual(first.tags.selected, ['called_customer', 'vin_requested']); assert.equal(first.tags.revision, 1);
  await rejects(save(SALES_A, { expectedRevision: 0, tags: [] }), 409, 'PIPELINE_CONFLICT');
  await rejects(save(SALES_A, { expectedRevision: 1, tags: ['vip'] }), 400);
  await rejects(save(SALES_A, { expectedRevision: 1, tags: ['quote_sent', 'quote_sent'] }), 400);
  await save(SALES_A, { expectedRevision: 1, tags: [] });
  assert.deepEqual(events(f, 'pipeline_tags_changed').map(e => e.detail).sort(), ['All tags removed.', 'Tags: Called customer, VIN requested.']);
});

test('AI suggestions use the job queue, cache per record, stage and revision, respect pause and budget and never send contact or payment data', async t => {
  const f = fixture(t); await teams(f); assignRecord(f, 'leads', 'lead-1', SALES_A.id);
  const ask = (user = SALES_A, id = 'lead-1', module = 'leads') => requestSuggestion(f.env, user, { requestId: rid(), module, recordId: id }, { verifySession: live(user) });
  const first = await ask();
  assert.equal(first.created, true); assert.equal(first.job.status, 'queued'); assert.equal(first.suggestion.notice, SUGGESTION_NOTICE);
  assert.deepEqual(first.suggestion.missing, ['VIN not received', 'No delivery ZIP']);
  assert.equal(first.suggestion.nextAction.source, 'rules'); assert.match(first.suggestion.nextAction.text, /Request the VIN/);
  assert.deepEqual({ available: first.suggestion.priceHint.available, count: first.suggestion.priceHint.count, low: first.suggestion.priceHint.lowCents, high: first.suggestion.priceHint.highCents }, { available: true, count: 2, low: 90000, high: 150000 });
  const input = f.ops.prepare('SELECT input_json FROM ai_jobs WHERE id=?').get(first.job.id).input_json;
  assert.doesNotMatch(input, new RegExp([EMAIL, '5550100', 'Fixture Customer', '_cents', 'payment_status', '"zip"', '"vin"', '"email"', '"phone"'].join('|'), 'i'));
  assert.match(input, /Responsible team: Sales/);
  const cached = await ask();
  assert.deepEqual({ created: cached.created, cached: cached.cached }, { created: false, cached: true });
  assert.equal(f.ops.prepare('SELECT COUNT(*) n FROM ai_jobs').get().n, 1);
  const processed = await processJobs(f.env, { limit: 1 });
  assert.equal(processed.completed, 1, JSON.stringify(processed));
  assert.equal(f.calls.model, 1);
  assert.doesNotMatch(JSON.stringify(f.calls.last), /customer@example|5550100|150000/);
  const ready = await getPipelineRecord(f.env, SALES_B, 'leads', 'lead-1');
  assert.deepEqual({ status: ready.suggestion.ai.status, next: ready.suggestion.nextAction, draft: ready.suggestion.draft }, { status: 'completed', next: { text: 'Ask the customer for the VIN today.', source: 'ai' }, draft: { text: 'Hi, could you share your VIN?', source: 'ai' } });
  // A new stage revision gets a new cached suggestion; the old card stays keyed to its revision.
  await change(f, SALES_A, { action: 'set_stage', module: 'leads', recordId: 'lead-1', expectedRevision: 0, stage: 'contacted', acknowledgeWarnings: true });
  const second = await ask();
  assert.equal(second.created, true);
  assert.deepEqual(f.ops.prepare('SELECT stage,stage_revision,status FROM ops_record_suggestions ORDER BY stage_revision').all().map(r => [r.stage, r.stage_revision, r.status]), [['new', 0, 'queued'], ['contacted', 1, 'queued']]);
  // Paused automation: no job, rule-based card only.
  f.ops.prepare("UPDATE settings SET value=? WHERE key='automation'").run(JSON.stringify({ enabled: false, onOpen: false, maxPerRun: 1, maxPerDay: 5 }));
  const paused = await ask(SALES_A, 'lead-2');
  assert.equal(paused.suggestion.ai.status, 'paused'); assert.equal(f.ops.prepare("SELECT COUNT(*) n FROM ai_jobs WHERE record_id='lead-2'").get().n, 0);
  const pausedAgain = await ask(SALES_A, 'lead-2'); assert.equal(pausedAgain.paused, true);
  assert.equal(events(f, 'pipeline_suggestion_requested').filter(e => e.record_id === 'lead-2').length, 1, 'repeat opens of a paused card are not re-audited');
  // Budget reached: no job either.
  f.ops.prepare("UPDATE settings SET value=? WHERE key='automation'").run(JSON.stringify({ enabled: true, onOpen: false, maxPerRun: 1, maxPerDay: 2 }));
  f.ops.prepare('INSERT INTO ai_daily_usage(day,attempts,updated_at) VALUES(?,2,?) ON CONFLICT(day) DO UPDATE SET attempts=2').run(new Date().toISOString().slice(0, 10), new Date().toISOString());
  const budget = await ask(SALES_A, 'order-1', 'orders');
  assert.equal(budget.suggestion.ai.status, 'budget'); assert.equal(budget.budget, true);
  assert.equal(f.ops.prepare("SELECT COUNT(*) n FROM ai_jobs WHERE record_id='order-1'").get().n, 0);
  f.env.AI_DAILY_BUDGET = '1';
  assert.equal((await ask(SALES_A, 'order-1', 'orders')).suggestion.ai.status, 'budget');
});

test('suggestion snapshots carry only presence flags and part facts, and scheduled lead scans link their job to the card', async t => {
  const f = fixture(t, { ai: false }); await teams(f);
  const snapshot = suggestionSnapshot({ module: 'orders', id: 'order-1', stage: 'paid', active: null, tagRow: { tags_json: '["tracking_added"]' }, facts: { paid: true, hasPostal: true, hasTracking: false, items: ['Engine'] } });
  assert.deepEqual(Object.keys(snapshot).sort(), ['created_at', 'current_stage', 'handoff_status', 'id', 'is_delivery_area_known', 'is_tracking_added', 'items', 'missing_description', 'tag_notes']);
  const unavailable = await requestSuggestion(f.env, SALES_A, { requestId: rid(), module: 'leads', recordId: 'lead-1' }, { verifySession: live(SALES_A) });
  assert.equal(unavailable.suggestion.ai.status, 'unavailable');
  f.ops.prepare("INSERT INTO ai_jobs(id,team,module,record_id,owner_id,owner_name,owner_role,status,dedup_key,input_json,model,automatic,created_at,updated_at) VALUES('job-scan','sales','leads','lead-2','system','Scheduled','admin','queued','d','{}','m',1,?,?)").run(new Date().toISOString(), new Date().toISOString());
  assert.equal(await linkScheduledSuggestion(f.env, 'leads', 'lead-2', 'job-scan'), true);
  assert.equal(await linkScheduledSuggestion(f.env, 'leads', 'lead-2', 'job-scan'), false);
  const view = await getPipelineRecord(f.env, SALES_A, 'leads', 'lead-2');
  assert.deepEqual({ status: view.suggestion.ai.status, job: view.suggestion.ai.jobId }, { status: 'queued', job: 'job-scan' });
});

test('pipeline storage failures surface a coded 503 instead of a partial view', async t => {
  const f = fixture(t); f.ops.exec('DROP TABLE ops_record_stages');
  await rejects(getPipelineRecord(f.env, ADMIN, 'leads', 'lead-1'), 503, 'PIPELINE_STORAGE_UNAVAILABLE');
});

const completeJob = (f, id, result) => f.ops.prepare("UPDATE ai_jobs SET status='completed',result_json=? WHERE id=?").run(JSON.stringify({ risks: [], missing: [], citations: [], ...result }), id);

test('suggestion cards never reuse or reveal another account\'s private AI analysis', async t => {
  const f = fixture(t); await teams(f);
  // A manager's own analysis with a custom instruction (not automatic, not from the pipeline).
  const mine = await enqueueJob(f.env, { team: 'sales', module: 'leads', recordId: 'lead-1', user: SALES_MGR, record: { id: 'lead-1', status: 'new' }, instruction: 'Manager-only coaching note', automatic: false });
  completeJob(f, mine.job.id, { summary: 'MANAGER PRIVATE SUMMARY', suggestions: ['MANAGER PRIVATE NEXT STEP'], draft: 'MANAGER DRAFT' });
  // An agent's request does not link the manager's job; it queues the pipeline's own analysis instead.
  const agent = await requestSuggestion(f.env, SALES_B, { requestId: rid(), module: 'leads', recordId: 'lead-1' }, { verifySession: live(SALES_B) });
  assert.notEqual(agent.linked, true);
  assert.notEqual(agent.suggestion.ai.jobId, mine.job.id);
  assert.doesNotMatch(JSON.stringify(agent), /MANAGER PRIVATE|MANAGER DRAFT/);
  // A manager may reuse their own analysis; the linked card then stays private to accounts that may open it.
  const f2 = fixture(t); await teams(f2);
  const own = await enqueueJob(f2.env, { team: 'sales', module: 'leads', recordId: 'lead-1', user: SALES_MGR, record: { id: 'lead-1', status: 'new' }, instruction: 'Manager-only coaching note', automatic: false });
  completeJob(f2, own.job.id, { summary: 'MANAGER PRIVATE SUMMARY', suggestions: ['MANAGER PRIVATE NEXT STEP'], draft: 'MANAGER DRAFT' });
  const linked = await requestSuggestion(f2.env, SALES_MGR, { requestId: rid(), module: 'leads', recordId: 'lead-1' }, { verifySession: live(SALES_MGR) });
  assert.equal(linked.linked, true); assert.equal(linked.suggestion.ai.jobId, own.job.id);
  assert.equal(linked.suggestion.nextAction.text, 'MANAGER PRIVATE NEXT STEP');
  for (const viewer of [SALES_A, SALES_B]) {
    const view = await getPipelineRecord(f2.env, viewer, 'leads', 'lead-1');
    assert.equal(view.suggestion.ai.jobId, null, viewer.id);
    assert.equal(view.suggestion.ai.status, 'unavailable');
    assert.equal(view.suggestion.nextAction.source, 'rules');
    assert.doesNotMatch(JSON.stringify(view), /MANAGER PRIVATE|MANAGER DRAFT/);
  }
  assert.equal((await getPipelineRecord(f2.env, ADMIN, 'leads', 'lead-1')).suggestion.ai.jobId, own.job.id, 'administrators see every analysis');
  // Jobs from an assistant team outside the pipeline's teams are never reused, even for an administrator.
  const f3 = fixture(t); await teams(f3);
  const other = await enqueueJob(f3.env, { team: 'buying', module: 'leads', recordId: 'lead-1', user: ADMIN, record: { id: 'lead-1' }, automatic: false });
  const adminCard = await requestSuggestion(f3.env, ADMIN, { requestId: rid(), module: 'leads', recordId: 'lead-1' }, { verifySession: live(ADMIN) });
  assert.notEqual(adminCard.suggestion.ai.jobId, other.job.id);
});

test('suggestion cards hide a manual record analysis from a former assignee and brand-filter model output', async t => {
  const f = fixture(t); await teams(f);
  // Automatic scheduled analyses are shared with everyone who can open the record, but outside company names are removed.
  f.ops.prepare("INSERT INTO ai_jobs(id,team,module,record_id,owner_id,owner_name,owner_role,status,dedup_key,input_json,model,automatic,created_at,updated_at) VALUES('job-auto','sales','leads','lead-2','system','Scheduled','admin','queued','d','{}','m',1,?,?)").run(new Date().toISOString(), new Date().toISOString());
  completeJob(f, 'job-auto', { summary: 'Compare with e​Bay listings.', suggestions: ['Check Rock Auto, then quote.', 'Call the customer.'], draft: 'Cheaper than ｅＢａｙ, we promise.\nThanks' });
  assert.equal(await linkScheduledSuggestion(f.env, 'leads', 'lead-2', 'job-auto'), true);
  const view = await getPipelineRecord(f.env, SALES_A, 'leads', 'lead-2');
  assert.equal(view.suggestion.ai.jobId, 'job-auto');
  assert.equal(view.suggestion.ai.summary, 'Compare with [outside company removed] listings.');
  assert.deepEqual(view.suggestion.ai.suggestions, ['Check [outside company removed], then quote.', 'Call the customer.']);
  assert.deepEqual(view.suggestion.nextAction, { text: 'Check [outside company removed], then quote.', source: 'ai' });
  assert.deepEqual(view.suggestion.draft, { text: 'Cheaper than [outside company removed], we promise.', source: 'ai' });
  assert.doesNotMatch(JSON.stringify(view.suggestion), /bay|Rock ?Auto/i);
  // A manual lead's linked analysis disappears for an agent once the lead is reassigned away from them.
  const id = 'manual-lead:' + crypto.randomUUID(), now = new Date().toISOString();
  f.ops.prepare("INSERT INTO ops_manual_records(id,module,request_id,actor_id,actor_name,actor_role,payload_hash,record_json,items_json,receipt_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, 'leads', rid(), SALES_A.id, 'A', 'sales', 'a'.repeat(64), JSON.stringify({ id, origin: 'manual', status: 'new', make: 'Toyota', model: 'Camry', year: '2015' }), '[]', '{}', now, now);
  assignRecord(f, 'leads', id, SALES_A.id);
  const card = await requestSuggestion(f.env, SALES_A, { requestId: rid(), module: 'leads', recordId: id }, { verifySession: live(SALES_A) });
  completeJob(f, card.job.id, { summary: 'Manual lead summary', suggestions: ['Manual next step'], draft: 'Manual draft' });
  assert.equal((await getPipelineRecord(f.env, SALES_A, 'leads', id)).suggestion.nextAction.text, 'Manual next step');
  assignRecord(f, 'leads', id, SALES_B.id);
  const reassigned = await getPipelineRecord(f.env, SALES_B, 'leads', id);
  assert.equal(reassigned.suggestion.nextAction.text, 'Manual next step', 'the pipeline analysis follows the record to its current assignee');
  await rejects(getPipelineRecord(f.env, SALES_A, 'leads', id), 404);
});

test('an unpaid order is a hard block for agents; only a team manager or administrator can acknowledge it', async t => {
  const f = fixture(t); await teams(f); available(f, SUPPORT_A);
  f.insert('orders', { id: 'order-unpaid', order_number: 'U-1', status: 'pending', payment_status: 'unpaid', created_at: sourceTime(), ship_postal: '30301' });
  assert.equal(runPrechecks({ module: 'orders', fromStage: null, toStage: 'paid', ownerTeam: 'sales', targetTeam: 'support', facts: { paid: false } }).outcome, 'block');
  assert.equal(runPrechecks({ module: 'orders', fromStage: null, toStage: 'paid', ownerTeam: 'sales', targetTeam: 'support', facts: { paid: false }, canOverridePayment: true }).outcome, 'warning');
  const preview = await previewPrecheck(f.env, SALES_A, 'orders', 'order-unpaid', { stage: 'paid' });
  assert.equal(preview.outcome, 'block');
  for (const acknowledgeWarnings of [false, true]) {
    const refused = await change(f, SALES_A, { action: 'set_stage', module: 'orders', recordId: 'order-unpaid', expectedRevision: 0, stage: 'paid', acknowledgeWarnings });
    assert.deepEqual({ applied: refused.applied, reason: refused.reason }, { applied: false, reason: 'blocked' });
    assert.deepEqual(refused.precheck.findings.map(x => x.code + ':' + x.severity), ['payment_not_confirmed:block']);
  }
  assert.deepEqual(steps(f, 'orders', 'order-unpaid'), {}, 'no handoff chain starts');
  assert.equal(f.ops.prepare("SELECT COUNT(*) n FROM ops_record_stages WHERE record_id='order-unpaid'").get().n, 0);
  assert.equal(f.ops.prepare("SELECT COUNT(*) n FROM ops_stage_prechecks WHERE record_id='order-unpaid' AND outcome='block' AND applied=0").get().n, 2);
  // A sales manager may confirm it after acknowledging the warning.
  const warned = await change(f, SALES_MGR, { action: 'set_stage', module: 'orders', recordId: 'order-unpaid', expectedRevision: 0, stage: 'paid' });
  assert.equal(warned.reason, 'needs_acknowledgement');
  const confirmed = await change(f, SALES_MGR, { action: 'set_stage', module: 'orders', recordId: 'order-unpaid', expectedRevision: 0, stage: 'paid', acknowledgeWarnings: true });
  assert.equal(confirmed.applied, true);
});

test('managers and admins add their own tags or statuses; staff then use them like the built-in ones', async t => {
  const f = fixture(t); await teams(f); assignRecord(f, 'leads', 'lead-1', SALES_A.id);
  const tag = (user, body) => mutateTagOptions(f.env, user, { requestId: rid(), ...body }, { verifySession: live(user) });
  await rejects(tag(SALES_A, { action: 'create', label: 'Waiting for photos' }), 403, 'PIPELINE_FORBIDDEN');
  const made = await tag(SALES_MGR, { action: 'create', label: '  Waiting   for photos ' });
  assert.match(made.key, /^c_waiting_for_photos_[0-9a-f]{6}$/);
  assert.equal(made.options.find(o => o.key === made.key).label, 'Waiting for photos');
  await rejects(tag(ADMIN, { action: 'create', label: 'waiting FOR photos' }), 409, 'PIPELINE_CONFLICT');
  await rejects(tag(ADMIN, { action: 'create', label: 'Voicemail left' }), 409, 'PIPELINE_CONFLICT');
  await rejects(tag(ADMIN, { action: 'create', label: CARD }), 400);
  await rejects(tag(ADMIN, { action: 'create', label: '<b>x</b>' }), 400);
  await rejects(tag(ADMIN, { action: 'create', label: 'x' }), 400);
  const saved = await savePipelineTags(f.env, SALES_A, { requestId: rid(), module: 'leads', recordId: 'lead-1', expectedRevision: 0, tags: [made.key, 'voicemail_left'] }, { verifySession: live(SALES_A) });
  assert.deepEqual(saved.tags.selected.sort(), [made.key, 'voicemail_left'].sort());
  await tag(ADMIN, { action: 'archive', key: made.key });
  assert.ok(!(await tagOptions(f.env)).some(o => o.key === made.key));
  assert.ok(events(f, 'pipeline_tag_created').length === 1 && events(f, 'pipeline_tag_archived').length === 1);
});

test('part prices an agent typed in are saved on the record, cheapest first, without card numbers or other people\'s records', async t => {
  const f = fixture(t); await teams(f); assignRecord(f, 'leads', 'lead-1', SALES_A.id);
  assert.equal(priceCents('$1,250.50'), 125050); assert.equal(priceCents(850), 85000);
  const price = (user, body) => mutatePartPrice(f.env, user, { action: 'create', requestId: rid(), module: 'leads', recordId: 'lead-1', ...body });
  const requestId = rid();
  await price(SALES_A, { requestId, seller: 'Fixture Yard A', price: '900', miles: '72,000', grade: 'A' });
  await price(SALES_A, { requestId, seller: 'Fixture Yard A', price: '900' });
  const list = await price(SALES_A, { seller: 'Fixture Yard B', price: '$850.00', note: '90 day warranty' });
  assert.deepEqual(list.prices.map(p => [p.seller, p.priceCents, p.miles]), [['Fixture Yard B', 85000, null], ['Fixture Yard A', 90000, 72000]], 'a repeated request is saved once and the cheapest is first');
  assert.equal(list.lowest.seller, 'Fixture Yard B'); assert.equal(list.prices[0].source, 'car-part.com');
  await rejects(price(SALES_A, { seller: 'Fixture Yard C', price: '900', note: 'card ' + CARD }), 400, 'PART_PRICE_CARD_NUMBER');
  await rejects(price(SALES_A, { seller: '', price: '900' }), 400);
  await rejects(price(SALES_A, { seller: 'Fixture Yard C', price: 'abc' }), 400);
  await rejects(price(SALES_A, { seller: 'Fixture Yard C', price: '900', vin: VIN }), 400);
  await rejects(price(SALES_A, { module: 'tickets', seller: 'Fixture Yard C', price: '900' }), 404);
  const removed = await mutatePartPrice(f.env, SALES_A, { action: 'remove', requestId: rid(), module: 'leads', recordId: 'lead-1', id: list.prices[0].id });
  assert.deepEqual(removed.prices.map(p => p.seller), ['Fixture Yard A']);
  assert.deepEqual((await listPartPrices(f.env, ADMIN, 'leads', 'lead-1')).prices.map(p => p.priceCents), [90000]);
  assert.equal(events(f, 'part_price_saved').length, 2); assert.equal(events(f, 'part_price_removed').length, 1);
});
