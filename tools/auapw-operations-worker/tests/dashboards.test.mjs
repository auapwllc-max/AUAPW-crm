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
  startPaidOrderChains, assignQueuedSteps, suggestionSnapshot, pipelineMeta, mutateTagOptions, tagOptions,
  listStageRequests, decideStageRequest, APPROVAL_STAGES, getLeadBoard
} from '../src/pipeline.js';
import { closeBusinessDay, dayReportText } from '../src/owner-alerts.js';
import { saveWorkLimit, saveMemberAccess, workControls, withMemberAccess, getAgentResults, atLimit, requireAssistant } from '../src/team-controls.js';
import { listRecords, readRecord } from '../src/data.js';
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
const SCHEMAS = ['schema.sql', 'ai-schema.sql', 'manual-records-schema.sql', 'knowledge-schema.sql', 'routing-schema.sql', 'crm-schema.sql', 'collaboration-schema.sql', 'oversight-schema.sql', 'pipeline-schema.sql', 'worktools-schema.sql', 'team-chat-schema.sql', 'owner-alerts-schema.sql', 'dashboards-schema.sql'];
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

const move = (f, user, recordId, stage, expectedRevision, extra = {}) => mutatePipeline(f.env, user, { action: 'set_stage', requestId: rid(), module: 'leads', recordId, expectedRevision, stage, acknowledgeWarnings: true, ...extra }, { verifySession: live(user) });
const revisionOf = (f, recordId) => Number(f.ops.prepare("SELECT revision FROM ops_record_stages WHERE module='leads' AND record_id=?").get(recordId)?.revision || 0);

// Staff dashboards on the live portal: your seven lead stages.
test('leads use the seven stages: New, Contacted, Quote sent, Negotiating, Payment pending, Won, Lost', () => {
  assert.deepEqual(LEAD_STAGES.map(s => s.label), ['New', 'Contacted', 'Quote sent', 'Negotiating', 'Payment pending', 'Won', 'Lost']);
  assert.deepEqual([...APPROVAL_STAGES], ['negotiating']);
  assert.deepEqual(pipelineMeta(SALES_A).leadStages.map(s => s.key), ['new', 'contacted', 'quote_sent', 'negotiating', 'payment_pending', 'won', 'lost']);
});

test('the stage migration rebuilds an older stage table, keeps every row and accepts the new stages', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../pipeline-schema.sql', import.meta.url), 'utf8').replace("'follow_up','negotiating','payment_pending','won'", "'follow_up','won'"));
  db.prepare("INSERT INTO ops_record_stages(module,record_id,stage,team,revision,last_request_id,updated_by,created_at,updated_at) VALUES('leads','old-1','follow_up','sales',3,'r','u','t','t')").run();
  assert.throws(() => db.prepare("INSERT INTO ops_record_stages(module,record_id,stage,team,revision,last_request_id,updated_by,created_at,updated_at) VALUES('leads','x','negotiating','sales',1,'r','u','t','t')").run());
  const migration = readFileSync(new URL('../pipeline-stages-migration.sql', import.meta.url), 'utf8');
  db.exec(migration); db.exec(migration);
  assert.deepEqual(db.prepare('SELECT record_id,stage,revision FROM ops_record_stages').all().map(r => ({ ...r })), [{ record_id: 'old-1', stage: 'follow_up', revision: 3 }]);
  db.prepare("INSERT INTO ops_record_stages(module,record_id,stage,team,revision,last_request_id,updated_by,created_at,updated_at) VALUES('leads','x','payment_pending','sales',1,'r','u','t','t')").run();
  db.close();
});

test('a lead saved at the retired Follow-up stage reads as Negotiating', async t => {
  const f = fixture(t); await teams(f);
  f.ops.prepare("INSERT INTO ops_record_stages(module,record_id,stage,team,revision,last_request_id,updated_by,created_at,updated_at) VALUES('leads','lead-2','follow_up','sales',1,'r','u','t','t')").run();
  const view = await getPipelineRecord(f.env, SALES_MGR, 'leads', 'lead-2');
  assert.equal(view.stage.key, 'negotiating'); assert.equal(view.stage.label, 'Negotiating');
});

test('a Sales agent asks a Sales manager before moving a lead to Negotiating; the manager approves it', async t => {
  const f = fixture(t); await teams(f); assignRecord(f, 'leads', 'lead-2', SALES_A.id);
  assert.equal((await move(f, SALES_A, 'lead-2', 'quote_sent', 0)).applied, true);
  const preview = await previewPrecheck(f.env, SALES_A, 'leads', 'lead-2', { stage: 'negotiating' });
  assert.equal(preview.needsApproval, true); assert.equal(preview.pending, null);
  const cursor = new Date(Date.now() - 1000).toISOString();
  const asked = await move(f, SALES_A, 'lead-2', 'negotiating', 1);
  assert.equal(asked.applied, false); assert.equal(asked.reason, 'needs_manager_approval'); assert.equal(asked.approval.fromLabel, 'Quote sent'); assert.equal(asked.approval.toLabel, 'Negotiating');
  assert.equal(revisionOf(f, 'lead-2'), 1, 'the stage did not change');
  const again = await move(f, SALES_A, 'lead-2', 'negotiating', 1);
  assert.equal(again.reason, 'approval_pending'); assert.equal(again.approval.id, asked.approval.id);
  const view = await getPipelineRecord(f.env, SALES_A, 'leads', 'lead-2');
  assert.equal(view.approval.pending.id, asked.approval.id); assert.equal(view.approval.needed, true);
  const alerts = await getAlerts(f.env, SALES_MGR, cursor);
  assert.ok(alerts.alerts.some(a => a.kind === 'approval' && a.recordId === 'lead-2' && /Negotiating/.test(a.title)));
  assert.ok(!(await getAlerts(f.env, SUPPORT_MGR, cursor)).alerts.some(a => a.kind === 'approval'), 'other teams are not alerted');
  await rejects(listStageRequests(f.env, SALES_A), 403, 'PIPELINE_FORBIDDEN');
  await rejects(listStageRequests(f.env, SUPPORT_MGR), 403, 'PIPELINE_FORBIDDEN');
  const list = await listStageRequests(f.env, SALES_MGR);
  assert.equal(list.rows.length, 1); assert.equal(list.rows[0].part, 'Transmission'); assert.equal(list.rows[0].vehicle, '2012 Honda Civic');
  assert.ok(!JSON.stringify(list).includes(EMAIL), 'no customer contact details');
  await rejects(decideStageRequest(f.env, SALES_A, asked.approval.id, { requestId: rid(), decision: 'approve' }, { verifySession: live(SALES_A) }), 403, 'PIPELINE_FORBIDDEN');
  const approved = await decideStageRequest(f.env, SALES_MGR, asked.approval.id, { requestId: rid(), decision: 'approve' }, { verifySession: live(SALES_MGR) });
  assert.equal(approved.applied, true); assert.equal(approved.view.stage.key, 'negotiating'); assert.equal(approved.approval.status, 'approved'); assert.equal(approved.approval.decidedName, SALES_MGR.name);
  assert.equal((await decideStageRequest(f.env, SALES_MGR, asked.approval.id, { requestId: rid(), decision: 'decline' }, { verifySession: live(SALES_MGR) })).replayed, true);
  assert.equal((await listStageRequests(f.env, ADMIN)).rows.length, 0);
  const events = f.ops.prepare("SELECT action,outcome FROM events WHERE action LIKE 'pipeline_stage_approval%' ORDER BY created_at").all().map(r => [r.action, r.outcome]);
  assert.deepEqual(events, [['pipeline_stage_approval_requested', 'negotiating'], ['pipeline_stage_approval_decided', 'approved']]);
});

test('a manager moves a lead to Negotiating directly; a decline or another move closes the request', async t => {
  const f = fixture(t); await teams(f); assignRecord(f, 'leads', 'lead-2', SALES_A.id);
  assert.equal((await move(f, SALES_MGR, 'lead-2', 'negotiating', 0)).applied, true, 'no approval needed for a Sales manager');
  assert.equal((await move(f, SALES_A, 'lead-2', 'quote_sent', 1)).applied, true);
  const first = await move(f, SALES_A, 'lead-2', 'negotiating', 2);
  const declined = await decideStageRequest(f.env, ADMIN, first.approval.id, { requestId: rid(), decision: 'decline' }, { verifySession: live(ADMIN) });
  assert.equal(declined.applied, false); assert.equal(declined.approval.status, 'declined'); assert.equal(revisionOf(f, 'lead-2'), 2);
  const second = await move(f, SALES_A, 'lead-2', 'negotiating', 2); assert.equal(second.reason, 'needs_manager_approval');
  assert.equal((await move(f, SALES_A, 'lead-2', 'payment_pending', 2)).applied, true, 'other moves do not wait');
  assert.equal(f.ops.prepare('SELECT status FROM ops_stage_requests WHERE id=?').get(second.approval.id).status, 'superseded');
  const late = await decideStageRequest(f.env, SALES_MGR, second.approval.id, { requestId: rid(), decision: 'approve' }, { verifySession: live(SALES_MGR) });
  assert.equal(late.replayed, true); assert.equal(late.approval.status, 'superseded'); assert.equal(revisionOf(f, 'lead-2'), 3, 'a closed request changes nothing');
});

test('each agent’s day report is written by their team assistant and posted once to the Everyone team chat', async t => {
  const f = fixture(t, { ai: false }); await teams(f);
  const prompts = [];
  f.env.AI = { async run(_model, input) { prompts.push(input); return { response: 'Worked two leads, sent one quote and has one lead waiting for payment. Tomorrow: confirm payment on the Civic transmission lead.' }; } };
  const ev = (user, action, at, extra = {}) => f.ops.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)").run(rid(), user.id, user.name, user.role, action, extra.module || 'leads', extra.recordId || 'lead-2', extra.outcome || '', '', at);
  ev(SALES_A, 'pipeline_stage_changed', '2026-12-10T10:00:00.000Z', { outcome: 'quote_sent' });
  ev(SALES_A, 'record_opened', '2026-12-10T10:01:00.000Z');
  ev(SUPPORT_A, 'note_added', '2026-12-10T11:00:00.000Z', { module: 'orders', recordId: 'order-1' });
  ev(SALES_MGR, 'record_opened', '2026-12-10T11:00:00.000Z');
  const now = Date.parse('2026-12-11T00:30:00.000Z');
  const closed = await closeBusinessDay(f.env, { now });
  assert.equal(closed.posted, 2, 'agents only, not managers');
  const posts = f.ops.prepare("SELECT channel,sender_id,body FROM ops_team_chat_messages ORDER BY body").all();
  assert.ok(posts.every(p => p.channel === 'general' && p.sender_id === 'system'));
  const sales = posts.find(p => p.body.includes(SALES_A.name));
  assert.match(sales.body, /written by Sales Popat/); assert.match(sales.body, /Tomorrow: confirm payment/); assert.match(sales.body, /Stage moves 1/); assert.match(sales.body, /Calls are not counted yet/);
  assert.match(posts.find(p => p.body.includes(SUPPORT_A.name)).body, /written by Support Popat/);
  const facts = JSON.parse(prompts[0].messages[1].content);
  assert.deepEqual(facts.recordsWorked, [{ record: 'lead lead-2', actions: ['moved to quote sent'] }]);
  assert.ok(!JSON.stringify(prompts).includes(EMAIL) && !JSON.stringify(prompts).includes('Fixture Customer'), 'no customer details reach the assistant');
  await closeBusinessDay(f.env, { now });
  assert.equal(f.ops.prepare('SELECT count(*) AS n FROM ops_team_chat_messages').get().n, 2, 'never posted twice');
});

test('without the assistant the day report still posts with the plain counts', async t => {
  const f = fixture(t, { ai: false }); await teams(f);
  f.ops.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) VALUES(?,?,?,?,'record_opened','leads','lead-1','','',?)").run(rid(), SALES_B.id, SALES_B.name, SALES_B.role, '2026-12-10T10:00:00.000Z');
  assert.equal((await closeBusinessDay(f.env, { now: Date.parse('2026-12-11T00:30:00.000Z') })).posted, 1);
  const body = f.ops.prepare('SELECT body FROM ops_team_chat_messages').get().body;
  assert.doesNotMatch(body, /written by/); assert.match(body, /^Day report: Fixture Sales B, Dec 10/); assert.match(body, /records opened 1/);
  assert.match(dayReportText({ name: 'A', counts: {} }, '2026-12-10', { assistant: 'Sales Popat', text: 'Summary.' }), /written by Sales Popat\)\nSummary\./);
});

test('the assistant card shows availability from the offers the team saved and asks for a search when there are none', async t => {
  const f = fixture(t); await teams(f); assignRecord(f, 'leads', 'lead-2', SALES_A.id);
  let view = await getPipelineRecord(f.env, SALES_A, 'leads', 'lead-2');
  assert.deepEqual(view.suggestion.availability, { count: 0, lowCents: null, offers: [] });
  assert.match(view.suggestion.nextAction.text, /^Search Car-Part.com for this part/);
  const add = (id, seller, cents, miles) => f.ops.prepare("INSERT INTO ops_part_prices(id,request_id,module,record_id,source,seller,price_cents,miles,grade,status,created_by,created_name,created_at) VALUES(?,?,'leads','lead-2','car-part.com',?,?,?,'A','active','u','U',?)").run(id, rid(), seller, cents, miles, new Date().toISOString());
  add('p1', 'Yard One', 125000, 82000); add('p2', 'Yard Two', 98000, 110000);
  view = await getPipelineRecord(f.env, SALES_A, 'leads', 'lead-2');
  assert.equal(view.suggestion.availability.count, 2); assert.equal(view.suggestion.availability.lowCents, 98000); assert.equal(view.suggestion.availability.offers[0].seller, 'Yard Two');
  assert.doesNotMatch(view.suggestion.nextAction.text, /Search Car-Part.com/);
  await requestSuggestion(f.env, SALES_A, { requestId: rid(), module: 'leads', recordId: 'lead-2' }, { verifySession: live(SALES_A) });
  const job = f.ops.prepare('SELECT input_json FROM ai_jobs ORDER BY created_at DESC LIMIT 1').get();
  assert.match(job.input_json, /Supplier offers saved by the team: 2, lowest 980.00 USD with 110000 miles/);
  assert.match(job.input_json, /never quote supplier prices to the customer/);
});

test('a manager sets an agent’s work limit and automatic assignment skips the agent once the limit is reached', async t => {
  const f = fixture(t); await teams(f); available(f, SUPPORT_A);
  await rejects(saveWorkLimit(f.env, SALES_A, { requestId: rid(), userId: SUPPORT_A.id, maxOpen: 1, expectedRevision: 0 }, { verifySession: live(SALES_A) }), 403, 'OVERSIGHT_FORBIDDEN');
  await rejects(saveWorkLimit(f.env, SALES_MGR, { requestId: rid(), userId: SUPPORT_A.id, maxOpen: 1, expectedRevision: 0 }, { verifySession: live(SALES_MGR) }), 403, 'OVERSIGHT_FORBIDDEN');
  await rejects(saveWorkLimit(f.env, SUPPORT_MGR, { requestId: rid(), userId: SUPPORT_A.id, maxOpen: 0, expectedRevision: 0 }, { verifySession: live(SUPPORT_MGR) }), 400);
  const saved = await saveWorkLimit(f.env, SUPPORT_MGR, { requestId: rid(), userId: SUPPORT_A.id, maxOpen: 1, expectedRevision: 0 }, { verifySession: live(SUPPORT_MGR) });
  assert.equal(saved.control.maxOpen, 1); assert.equal(saved.control.limitRevision, 1); assert.equal(saved.control.openWork, 0);
  await rejects(saveWorkLimit(f.env, SUPPORT_MGR, { requestId: rid(), userId: SUPPORT_A.id, maxOpen: 2, expectedRevision: 0 }, { verifySession: live(SUPPORT_MGR) }), 409, 'OVERSIGHT_CONFLICT');
  assignRecord(f, 'leads', 'lead-1', SALES_A.id); assignRecord(f, 'leads', 'lead-2', SALES_A.id);
  const first = await move(f, SALES_MGR, 'lead-2', 'won', 0);
  assert.equal(first.assigned.userId, SUPPORT_A.id, 'under the limit: assigned');
  assert.deepEqual([...await atLimit(f.env, [SUPPORT_A.id, SUPPORT_MGR.id])], [SUPPORT_A.id]);
  const second = await move(f, SALES_MGR, 'lead-1', 'won', 0);
  assert.equal(second.assigned, null, 'at the limit: the step waits in the team queue');
  assert.equal(f.ops.prepare("SELECT status FROM ops_handoff_steps WHERE module='leads' AND record_id='lead-1' AND team='support'").get().status, 'queued');
  const removed = await saveWorkLimit(f.env, ADMIN, { requestId: rid(), userId: SUPPORT_A.id, maxOpen: null, expectedRevision: 1 }, { verifySession: live(ADMIN) });
  assert.equal(removed.control.maxOpen, null);
  assert.ok(f.ops.prepare("SELECT 1 FROM events WHERE action='work_limit_changed'").get());
});

test('an administrator makes an agent Limited and turns their assistant off; Limited agents see only their own leads', async t => {
  const f = fixture(t); await teams(f); assignRecord(f, 'leads', 'lead-2', SALES_A.id);
  await rejects(saveMemberAccess(f.env, SALES_MGR, { requestId: rid(), userId: SALES_A.id, accessLevel: 'limited', assistantEnabled: false, expectedRevision: 0 }, { verifySession: live(SALES_MGR) }), 403, 'OVERSIGHT_FORBIDDEN');
  await rejects(saveMemberAccess(f.env, ADMIN, { requestId: rid(), userId: SALES_MGR.id, accessLevel: 'limited', assistantEnabled: true, expectedRevision: 0 }, { verifySession: live(ADMIN) }), 400);
  const before = await listRecords(f.env, withMemberAccess(f.env, SALES_A), 'leads', new URLSearchParams());
  assert.equal(before.total, 1, 'no saved access level: Limited by default'); assert.equal(before.limitedToAssigned, true);
  await saveMemberAccess(f.env, ADMIN, { requestId: rid(), userId: SALES_A.id, accessLevel: 'all', assistantEnabled: true, expectedRevision: 0 }, { verifySession: live(ADMIN) });
  const all = await listRecords(f.env, withMemberAccess(f.env, SALES_A), 'leads', new URLSearchParams());
  assert.equal(all.total, 2, 'All access sees every lead'); assert.equal(all.limitedToAssigned, false);
  const saved = await saveMemberAccess(f.env, ADMIN, { requestId: rid(), userId: SALES_A.id, accessLevel: 'limited', assistantEnabled: false, expectedRevision: 1 }, { verifySession: live(ADMIN) });
  assert.equal(saved.control.accessLevel, 'limited'); assert.equal(saved.control.assistantEnabled, false);
  const agent = withMemberAccess(f.env, SALES_A);
  const after = await listRecords(f.env, agent, 'leads', new URLSearchParams('scope=all'));
  assert.deepEqual(after.rows.map(r => String(r.id)), ['lead-2']); assert.equal(after.limitedToAssigned, true);
  assert.equal(String((await readRecord(f.env, agent, 'leads', 'lead-2')).id), 'lead-2');
  await rejects(readRecord(f.env, agent, 'leads', 'lead-1'), 404);
  await rejects(getPipelineRecord(f.env, agent, 'leads', 'lead-1'), 404);
  await rejects(requireAssistant(agent), 403, 'OVERSIGHT_ASSISTANT_OFF');
  const card = await requestSuggestion(f.env, agent, { requestId: rid(), module: 'leads', recordId: 'lead-2' }, { verifySession: live(agent) });
  assert.equal(card.assistantOff, true); assert.equal(f.ops.prepare('SELECT count(*) AS n FROM ai_jobs').get().n, 0, 'no assistant work for an agent whose assistant is off');
  const manager = withMemberAccess(f.env, SALES_MGR);assert.equal((await listRecords(f.env, manager, 'leads', new URLSearchParams())).total, 2, 'managers always see everything');
  const controls = await workControls(f.env, [SALES_A.id, SALES_B.id]);
  assert.equal(controls.ready, true); assert.equal(controls.byUser.get(SALES_B.id).accessLevel, 'limited', 'no saved level shows as Limited, the default');
});

test('agents see their own results; team managers see their team’s; closed counts Won leads and handed-on order steps', async t => {
  const f = fixture(t); await teams(f); assignRecord(f, 'leads', 'lead-2', SALES_A.id); assignRecord(f, 'leads', 'lead-1', SALES_A.id);
  await move(f, SALES_A, 'lead-2', 'won', 0); await move(f, SALES_A, 'lead-1', 'quote_sent', 0);
  const own = await getAgentResults(f.env, SALES_A, 'me');
  assert.equal(own.viewer, 'self'); assert.deepEqual(own.closed.thisMonth, { wonLeads: 1, orderSteps: 0, total: 1 });
  assert.equal(own.pending, 0); assert.equal(own.inProgress, 1);
  await rejects(getAgentResults(f.env, SALES_A, SALES_B.id), 403, 'OVERSIGHT_FORBIDDEN');
  await rejects(getAgentResults(f.env, SUPPORT_MGR, SALES_A.id), 403, 'OVERSIGHT_FORBIDDEN');
  const manager = await getAgentResults(f.env, SALES_MGR, SALES_A.id);
  assert.equal(manager.viewer, 'manager'); assert.equal(manager.agent.name, SALES_A.name);
  assert.equal((await getAgentResults(f.env, ADMIN, SALES_B.id)).closed.thisMonth.total, 0);
  await rejects(getAgentResults(f.env, ADMIN, SALES_MGR.id), 404);
});

test('sales help gives FAQs, rebuttals and part history for the customer’s question, the Car-Part.com search, and saved offers by grade', async t => {
  const f = fixture(t); await teams(f); assignRecord(f, 'leads', 'lead-2', SALES_A.id);
  const { getSalesHelp } = await import('../src/pipeline.js');
  const add = (seller, cents, grade) => f.ops.prepare("INSERT INTO ops_part_prices(id,request_id,module,record_id,source,seller,price_cents,miles,grade,status,created_by,created_name,created_at) VALUES(?,?,'leads','lead-2','car-part.com',?,?,80000,?,'active','u','U',?)").run(rid(), rid(), seller, cents, grade, new Date().toISOString());
  add('Yard One', 120000, 'A'); add('Yard Two', 90000, 'B'); add('Yard Three', 99000, 'A');
  const help = await getSalesHelp(f.env, SALES_A, 'leads', 'lead-2', { question: 'Why is your transmission price higher than the junkyard?' });
  assert.equal(help.carPart.url, 'https://www.car-part.com/'); assert.equal(help.carPart.search, '2012 Honda Civic Transmission');
  assert.equal(help.availability.count, 3); assert.equal(help.availability.lowCents, 90000);
  assert.deepEqual(help.availability.groups.map(g => [g.grade, g.count, g.lowCents, g.highCents]), [['B', 1, 90000, 90000], ['A', 2, 99000, 120000]]);
  assert.ok(help.rebuttals.length > 0, 'sales rebuttals'); assert.ok(help.faqs.length > 0, 'FAQs'); assert.ok(Array.isArray(help.history));
  assert.ok(help.rebuttals.every(item => item.title && typeof item.say === 'string'));
  assert.ok(!JSON.stringify(help).includes(EMAIL), 'no customer contact details');
  await rejects(getSalesHelp(f.env, SALES_A, 'leads', 'lead-2', { question: 'x'.repeat(301) }), 400);
  const limited = withMemberAccess(f.env, SALES_B);
  await saveMemberAccess(f.env, ADMIN, { requestId: rid(), userId: SALES_B.id, accessLevel: 'limited', assistantEnabled: true, expectedRevision: 0 }, { verifySession: live(ADMIN) });
  await rejects(getSalesHelp(f.env, limited, 'leads', 'lead-2'), 404);
});

test('the leads board shows visible leads in the seven stage columns, flags manager checks and respects Limited access', async t => {
  const f = fixture(t); await teams(f); assignRecord(f, 'leads', 'lead-2', SALES_A.id);
  await move(f, SALES_MGR, 'lead-1', 'contacted', 0);
  const board = await getLeadBoard(f.env, withMemberAccess(f.env, SALES_MGR));
  assert.deepEqual(board.columns.map(c => c.key), ['new', 'contacted', 'quote_sent', 'negotiating', 'payment_pending', 'won', 'lost']);
  assert.deepEqual(board.columns.find(c => c.key === 'contacted').cards.map(c => c.id), ['lead-1']);
  assert.deepEqual(board.columns.find(c => c.key === 'new').cards.map(c => c.id), ['lead-2']);
  assert.equal(board.isManager, true); assert.equal(board.shown, 2);
  assert.ok(board.columns.flatMap(c => c.cards).every(c => c.canMove));
  await saveMemberAccess(f.env, ADMIN, { requestId: rid(), userId: SALES_A.id, accessLevel: 'all', assistantEnabled: true, expectedRevision: 0 }, { verifySession: live(ADMIN) });
  const agentBoard = await getLeadBoard(f.env, withMemberAccess(f.env, SALES_A));
  const lead1 = agentBoard.columns.flatMap(c => c.cards).find(c => c.id === 'lead-1');
  assert.equal(lead1.revision, 1); assert.equal(agentBoard.isManager, false);
  const lead2 = agentBoard.columns.flatMap(c => c.cards).find(c => c.id === 'lead-2');
  assert.equal(lead2.canMove, true); assert.equal(lead2.ownerId, SALES_A.id);
  const asked = await move(f, SALES_A, 'lead-2', 'negotiating', 0);
  assert.equal(asked.applied, false);
  const pending = await getLeadBoard(f.env, withMemberAccess(f.env, SALES_A));
  assert.equal(pending.columns.flatMap(c => c.cards).find(c => c.id === 'lead-2').pendingApproval, true);
  f.ops.prepare("INSERT INTO ops_record_stages(module,record_id,stage,team,revision,last_request_id,updated_by,created_at,updated_at) VALUES('leads','lead-1','follow_up','sales',2,'r','u','t','t') ON CONFLICT(module,record_id) DO UPDATE SET stage='follow_up'").run();
  const legacy = await getLeadBoard(f.env, withMemberAccess(f.env, SALES_MGR));
  assert.deepEqual(legacy.columns.find(c => c.key === 'negotiating').cards.map(c => c.id), ['lead-1']);
  await saveMemberAccess(f.env, ADMIN, { requestId: rid(), userId: SALES_A.id, accessLevel: 'limited', assistantEnabled: true, expectedRevision: 1 }, { verifySession: live(ADMIN) });
  const limited = await getLeadBoard(f.env, withMemberAccess(f.env, SALES_A));
  assert.deepEqual(limited.columns.flatMap(c => c.cards).map(c => c.id), ['lead-2']); assert.equal(limited.limitedToAssigned, true);
  await rejects(getLeadBoard(f.env, SALES_A, { scope: 'everyone' }), 400);
});
