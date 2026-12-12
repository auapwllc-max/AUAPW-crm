import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { SOURCE_COLUMNS } from '../src/schema.js';
import { saveTeamSettings, getTeamSettings } from '../src/oversight.js';
import { getPipelineRecord } from '../src/pipeline.js';
import {
  STORAGE_MESSAGE, SHIPMENT_STATUSES, CLAIM, TASKS, logisticsAccess, getLogisticsOverview, getOrderShipment,
  mutateShipment, mutateSupplier, handleLogisticsApi
} from '../src/logistics.js';

const ADMIN = { id: 'lgc-admin', name: 'Fixture Admin', role: 'admin', is_active: 1 };
const BS_MGR = { id: 'lgc-bs-manager', name: 'Fixture Logistics Manager', role: 'staff', is_active: 1 };
const SHIP_A = { id: 'lgc-ship-a', name: 'Fixture Shipping A', role: 'staff', is_active: 1 };
const BUY_A = { id: 'lgc-buy-a', name: 'Fixture Buying A', role: 'staff', is_active: 1 };
const SALES_A = { id: 'lgc-sales-a', name: 'Fixture Sales A', role: 'sales', is_active: 1 };
const SUPPORT_A = { id: 'lgc-support-a', name: 'Fixture Support A', role: 'staff', is_active: 1 };
const PEOPLE = [ADMIN, BS_MGR, SHIP_A, BUY_A, SALES_A, SUPPORT_A];
const BASE = ['schema.sql', 'ai-schema.sql', 'manual-records-schema.sql', 'knowledge-schema.sql', 'routing-schema.sql', 'crm-schema.sql', 'collaboration-schema.sql', 'oversight-schema.sql', 'pipeline-schema.sql'];
const TRACKING = 'TRK-FIXTURE-0001', NOTE = 'Gate code fixture note', PICKUP = '100 Example Yard Rd', EMAIL = 'customer@example.invalid';
const sourceTime = (offset = 0) => new Date(Date.now() + offset).toISOString().replace('T', ' ').slice(0, 19);

function fixture(t, { logistics = true } = {}) {
  const source = new DatabaseSync(':memory:'), ops = new DatabaseSync(':memory:');
  t.after(() => { source.close(); ops.close(); });
  for (const [table, columns] of Object.entries(SOURCE_COLUMNS)) source.exec(`CREATE TABLE "${table}" (${columns.map(c => '"' + c.key + '" ' + (c.sqlType || 'TEXT')).join(',')})`);
  source.exec('CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT)');
  for (const file of [...BASE, ...(logistics ? ['logistics-schema.sql'] : [])]) ops.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  const insert = (table, row) => { const k = Object.keys(row); source.prepare(`INSERT INTO "${table}" (${k.map(x => '"' + x + '"').join(',')}) VALUES(${k.map(() => '?').join(',')})`).run(...Object.values(row)); };
  for (const p of PEOPLE) insert('users', { ...p, email: p.id + '@example.invalid', must_change_password: 0, totp_enabled: 1 });
  const created = sourceTime(-3600000);
  insert('orders', { id: 'order-1', order_number: 'DEMO-101', tracking_number: 'SRC-TRACK-1', email: EMAIL, status: 'paid', payment_status: 'paid', currency: 'USD', total_cents: 150000, created_at: created, paid_at: created });
  insert('order_items', { id: 'item-1', order_id: 'order-1', name: 'Example 2.5L engine assembly', unit_cents: 150000, qty: 1, line_cents: 150000 });
  insert('orders', { id: 'order-2', order_number: 'DEMO-102', email: EMAIL, status: 'paid', payment_status: 'paid', currency: 'USD', total_cents: 90000, created_at: created, paid_at: created });
  insert('suppliers', { id: 'src-sup-1', name: 'Example Yard', email: 'yard@example.invalid', phone: '', notes: 'private supplier note', created_at: created });
  insert('suppliers', { id: 'src-sup-2', name: 'Example Quiet Yard', email: '', phone: '', notes: '', created_at: created });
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
  return { env: { OPS: bind(ops, 'OPS'), READ: bind(source, 'READ') }, ops, source, insert };
}
const live = user => async () => user;
const rid = () => crypto.randomUUID();
async function rejects(promise, status, code) { await assert.rejects(promise, error => { assert.equal(error.status, status, error.message); if (code) assert.equal(error.code, code); return true; }); }
async function teams(f) {
  const settings = await getTeamSettings(f.env, ADMIN);
  await saveTeamSettings(f.env, ADMIN, { requestId: rid(), expectedRevision: settings.revision, members: [
    { userId: BS_MGR.id, assignment: 'buying_shipping_manager' }, { userId: SHIP_A.id, assignment: 'shipping_agent' }, { userId: BUY_A.id, assignment: 'buying_agent' },
    { userId: SALES_A.id, assignment: 'sales_agent' }, { userId: SUPPORT_A.id, assignment: 'support_agent' }
  ] }, { verifySession: live(ADMIN) });
}
const ship = (f, user, body) => mutateShipment(f.env, user, { requestId: rid(), ...body }, { verifySession: live(user) });
const supplier = (f, user, body) => mutateSupplier(f.env, user, { requestId: rid(), ...body }, { verifySession: live(user) });
const events = (f, prefix = 'logistics_') => f.ops.prepare("SELECT * FROM events WHERE action LIKE ? ORDER BY rowid").all(prefix + '%');
const taskRows = (f, id) => Object.fromEntries(f.ops.prepare('SELECT task_key,status FROM ops_shipment_tasks WHERE shipment_id=? ORDER BY position').all(id).map(r => [r.task_key, r.status]));

test('logistics schema is additive, constrains statuses and keeps one shipment per order', t => {
  const f = fixture(t);
  f.ops.exec(readFileSync(new URL('../logistics-schema.sql', import.meta.url), 'utf8'));
  const tables = f.ops.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'ops_s%' AND name IN ('ops_shipments','ops_shipment_tasks','ops_suppliers') ORDER BY name").all().map(r => r.name);
  assert.deepEqual(tables, ['ops_shipment_tasks', 'ops_shipments', 'ops_suppliers']);
  const row = "INSERT INTO ops_shipments(id,reference,order_id,status,revision,last_request_id,created_by,updated_by,created_at,updated_at) VALUES(?,?,?,?,1,'r','u','u','t','t')";
  f.ops.prepare(row).run('s1', 'SHP-0001', 'order-x', 'in_transit');
  assert.throws(() => f.ops.prepare(row).run('s2', 'SHP-0002', 'order-x', 'in_transit'), /UNIQUE/);
  assert.throws(() => f.ops.prepare(row).run('s3', 'SHP-0003', 'order-y', 'lost_at_sea'), /CHECK/);
  assert.throws(() => f.ops.prepare("UPDATE ops_shipments SET eta='next week' WHERE id='s1'").run(), /CHECK/);
  assert.throws(() => f.ops.prepare("UPDATE ops_shipments SET claim='maybe' WHERE id='s1'").run(), /CHECK/);
  assert.throws(() => f.ops.prepare("INSERT INTO ops_shipment_tasks(shipment_id,task_key,position,updated_at) VALUES('s1','invented',1,'t')").run(), /CHECK/);
  assert.throws(() => f.ops.prepare("INSERT INTO ops_suppliers(id,name,specialties_json,revision,last_request_id,created_by,updated_by,created_at,updated_at) VALUES('x','Yard','not json',1,'r','u','u','t','t')").run(), /CHECK/);
  const columns = f.ops.prepare('PRAGMA table_info(ops_suppliers)').all().map(c => c.name);
  for (const pii of ['email', 'phone', 'address', 'contact']) assert.ok(!columns.some(c => c === pii), 'ops_suppliers must not store ' + pii);
  assert.deepEqual(SHIPMENT_STATUSES.map(s => s.key), ['awaiting_pickup', 'packaging', 'quote_review', 'in_transit', 'delivered', 'exception']);
  assert.deepEqual(CLAIM.map(s => s.key), ['not_opened', 'damage_found', 'evidence_collection', 'submitted', 'under_review', 'approved', 'rejected', 'closed']);
  assert.equal(TASKS.length, 10);
});

test('access: shipping and buying teams and admins edit; sales and support read a summary; tracking is shipping only', async t => {
  const f = fixture(t);await teams(f);
  const rows = id => f.ops.prepare('SELECT user_id,team,is_manager FROM ops_team_members WHERE user_id=?').all(id);
  assert.deepEqual(logisticsAccess(SHIP_A, rows(SHIP_A.id)), { canRead: true, canEdit: true, canSeeTracking: true, canManageSuppliers: false, canSeeSuppliers: true, isManager: false, teams: ['shipping'] });
  assert.equal(logisticsAccess(BUY_A, rows(BUY_A.id)).canSeeTracking, false);
  assert.equal(logisticsAccess(BUY_A, rows(BUY_A.id)).canManageSuppliers, true);
  assert.equal(logisticsAccess(BS_MGR, rows(BS_MGR.id)).isManager, true);
  assert.equal(logisticsAccess(SALES_A, rows(SALES_A.id)).canEdit, false);
  assert.equal(logisticsAccess(SUPPORT_A, rows(SUPPORT_A.id)).canEdit, false);
  assert.equal(logisticsAccess(ADMIN, []).canSeeTracking, true);
  assert.equal(logisticsAccess({ id: 'c', role: 'customer' }, []).canRead, false);

  const created = await ship(f, SHIP_A, { action: 'create', orderId: 'order-1', changes: { carrier: 'Example Freight', tracking: TRACKING, eta: '2027-01-15', pickupLocation: PICKUP } });
  const id = created.shipment.id;
  for (const user of [SALES_A, SUPPORT_A]) {
    const view = await getLogisticsOverview(f.env, user);
    assert.equal(view.ready, true);
    assert.deepEqual(Object.keys(view.shipments[0]).sort(), ['eta', 'id', 'orderId', 'orderNumber', 'reference', 'revision', 'status', 'statusLabel', 'summary', 'updatedAt']);
    assert.equal(view.shipments[0].summary, true);assert.deepEqual(view.suppliers, []);assert.equal(view.metrics.openTasks, null);
    assert.doesNotMatch(JSON.stringify(view), new RegExp(TRACKING + '|' + PICKUP));
    await rejects(ship(f, user, { action: 'update', shipmentId: id, expectedRevision: 1, changes: { status: 'in_transit' } }), 403, 'LOGISTICS_FORBIDDEN');
    await rejects(supplier(f, user, { action: 'create', changes: { name: 'Sneaky Yard' } }), 403, 'LOGISTICS_FORBIDDEN');
  }
  const buyer = await getLogisticsOverview(f.env, BUY_A);
  assert.equal(buyer.shipments[0].tracking, null);assert.equal(buyer.shipments[0].trackingPresent, true);assert.equal(buyer.shipments[0].pickupLocation, PICKUP);
  assert.doesNotMatch(JSON.stringify(buyer), new RegExp(TRACKING));
  await rejects(ship(f, BUY_A, { action: 'update', shipmentId: id, expectedRevision: 1, changes: { tracking: 'TRK-OTHER' } }), 403, 'LOGISTICS_FORBIDDEN');
  const shipper = await getLogisticsOverview(f.env, SHIP_A);
  assert.equal(shipper.shipments[0].tracking, TRACKING);assert.equal(shipper.workload, null);
  const manager = await getLogisticsOverview(f.env, BS_MGR);
  assert.equal(manager.meta.isManager, true);assert.equal(manager.workload[0].coordinatorName, SHIP_A.name);assert.equal(manager.workload[0].openTasks, 9);
  assert.ok(manager.coordinators.some(c => c.id === SHIP_A.id) && !manager.coordinators.some(c => c.id === SALES_A.id));
  await rejects(getLogisticsOverview(f.env, { id: 'c', role: 'customer', is_active: 1 }), 403, 'LOGISTICS_FORBIDDEN');
});

test('create links one existing order, seeds nine tasks, is idempotent by request id and refuses duplicates', async t => {
  const f = fixture(t);await teams(f);
  await rejects(ship(f, SHIP_A, { action: 'create', orderId: 'order-missing' }), 404);
  const requestId = rid();
  const first = await mutateShipment(f.env, SHIP_A, { action: 'create', requestId, orderId: 'order-1' }, { verifySession: live(SHIP_A) });
  const s = first.shipment;
  assert.match(s.reference, /^SHP-[0-9A-F]{8}$/);assert.equal(s.orderNumber, 'DEMO-101');assert.equal(s.partDescription, 'Example 2.5L engine assembly');
  assert.equal(s.status, 'awaiting_pickup');assert.equal(s.revision, 1);assert.equal(s.coordinatorId, SHIP_A.id);
  assert.deepEqual(s.tasks.map(task => task.key), TASKS.filter(task => !task.claimOnly).map(task => task.key));
  assert.equal(s.openTasks, 9);
  const replay = await mutateShipment(f.env, SHIP_A, { action: 'create', requestId, orderId: 'order-1' }, { verifySession: live(SHIP_A) });
  assert.equal(replay.replayed, true);assert.equal(replay.shipment.id, s.id);
  await rejects(ship(f, BUY_A, { action: 'create', orderId: 'order-1' }), 409, 'LOGISTICS_DUPLICATE');
  assert.equal(f.ops.prepare('SELECT COUNT(*) n FROM ops_shipments').get().n, 1);
  assert.equal(f.ops.prepare('SELECT COUNT(*) n FROM ops_shipment_tasks').get().n, 9);
  assert.equal(events(f).length, 1);assert.equal(events(f)[0].module, 'orders');assert.equal(events(f)[0].record_id, 'order-1');
  assert.equal(f.source.prepare('SELECT COUNT(*) n FROM orders').get().n, 2, 'no duplicate source order');
  const forOrder = await getOrderShipment(f.env, SALES_A, 'order-1');
  assert.equal(forOrder.shipment.summary, true);assert.equal(forOrder.canCreate, false);
  const none = await getOrderShipment(f.env, BUY_A, 'order-2');
  assert.equal(none.shipment, null);assert.equal(none.canCreate, true);assert.equal(none.orderNumber, 'DEMO-102');
  assert.equal((await getOrderShipment(f.env, SALES_A, 'order-2')).canCreate, false);
  await rejects(ship(f, SHIP_A, { action: 'create', orderId: 'order-2', changes: { eta: '2027-02-30' } }), 400);
  await rejects(ship(f, SHIP_A, { action: 'create', orderId: 'order-2', changes: { status: 'teleported' } }), 400);
  await rejects(ship(f, SHIP_A, { action: 'create', orderId: 'order-2', changes: { coordinatorId: SALES_A.id } }), 400);
  await rejects(ship(f, SHIP_A, { action: 'create', orderId: 'order-2', invented: true }), 400);
  await rejects(mutateShipment(f.env, SHIP_A, { action: 'create', requestId: 'not-a-uuid', orderId: 'order-2' }, { verifySession: live(SHIP_A) }), 400);
  await rejects(mutateShipment(f.env, SHIP_A, { action: 'create', requestId: rid(), orderId: 'order-2' }, {}), 401, 'LOGISTICS_SESSION_CHANGED');
  await rejects(mutateShipment(f.env, SHIP_A, { action: 'create', requestId: rid(), orderId: 'order-2' }, { verifySession: live({ ...SHIP_A, role: 'sales' }) }), 403, 'LOGISTICS_SESSION_CHANGED');
});

test('updates use optimistic revisions, replay safely and complete derived tasks', async t => {
  const f = fixture(t);await teams(f);
  const { shipment } = await ship(f, SHIP_A, { action: 'create', orderId: 'order-1' });
  const requestId = rid();
  const updated = await mutateShipment(f.env, SHIP_A, { action: 'update', requestId, shipmentId: shipment.id, expectedRevision: 1, changes: { status: 'in_transit', freightQuote: 'approved', insurance: 'recorded', carrier: 'Example Freight', eta: '2027-01-20' } }, { verifySession: live(SHIP_A) });
  assert.equal(updated.shipment.revision, 2);assert.equal(updated.shipment.status, 'in_transit');assert.equal(updated.pipeline, null);
  const tasks = taskRows(f, shipment.id);
  assert.equal(tasks.freight_quote_approved, 'completed');assert.equal(tasks.insurance_recorded, 'completed');assert.equal(tasks.pickup_scheduled, 'pending');
  const replay = await mutateShipment(f.env, SHIP_A, { action: 'update', requestId, shipmentId: shipment.id, expectedRevision: 1, changes: { status: 'in_transit' } }, { verifySession: live(SHIP_A) });
  assert.equal(replay.replayed, true);assert.equal(replay.shipment.revision, 2);
  await rejects(ship(f, BUY_A, { action: 'update', shipmentId: shipment.id, expectedRevision: 1, changes: { carrier: 'Other Carrier' } }), 409, 'LOGISTICS_CONFLICT');
  await rejects(ship(f, BUY_A, { action: 'update', shipmentId: shipment.id, expectedRevision: 2, changes: { carrier: 'Example Freight' } }), 400);
  const task = await ship(f, BUY_A, { action: 'set_task', shipmentId: shipment.id, expectedRevision: 2, task: 'quality_checked', done: true });
  assert.equal(task.shipment.revision, 3);
  const checked = task.shipment.tasks.find(item => item.key === 'quality_checked');
  assert.equal(checked.done, true);assert.equal(checked.completedName, BUY_A.name);
  await rejects(ship(f, BUY_A, { action: 'set_task', shipmentId: shipment.id, expectedRevision: 3, task: 'quality_checked', done: true }), 409, 'LOGISTICS_CONFLICT');
  await rejects(ship(f, BUY_A, { action: 'set_task', shipmentId: shipment.id, expectedRevision: 3, task: 'claim_resolved', done: true }), 409, 'LOGISTICS_CONFLICT');
  const reopened = await ship(f, BUY_A, { action: 'set_task', shipmentId: shipment.id, expectedRevision: 3, task: 'quality_checked', done: false });
  assert.equal(reopened.shipment.tasks.find(item => item.key === 'quality_checked').done, false);
  assert.deepEqual(events(f).map(e => e.action), ['logistics_shipment_created', 'logistics_shipment_updated', 'logistics_task_completed', 'logistics_task_reopened']);
});

test('claim flow adds and resolves the claim task; delivery advances the order only through a passing pipeline check', async t => {
  const f = fixture(t);await teams(f);
  const { shipment } = await ship(f, ADMIN, { action: 'create', orderId: 'order-1' });
  let revision = 1;
  const step = async (changes, user = SHIP_A) => { const result = await ship(f, user, { action: 'update', shipmentId: shipment.id, expectedRevision: revision, changes }); revision = result.shipment.revision; return result; };
  const opened = await step({ claim: 'damage_found', status: 'exception' });
  assert.equal(opened.shipment.claimLabel, 'Damage found');
  assert.equal(taskRows(f, shipment.id).claim_resolved, 'pending');assert.equal(opened.shipment.openTasks, 10);
  for (const claim of ['evidence_collection', 'submitted', 'under_review', 'approved']) await step({ claim });
  assert.equal(taskRows(f, shipment.id).claim_resolved, 'pending');
  const closed = await step({ claim: 'closed', status: 'in_transit' });
  assert.equal(taskRows(f, shipment.id).claim_resolved, 'completed');assert.equal(closed.shipment.claim, 'closed');
  const before = await getPipelineRecord(f.env, ADMIN, 'orders', 'order-1');
  const delivered = await step({ status: 'delivered', podReference: 'POD-FIXTURE-1' }, ADMIN);
  assert.ok(delivered.shipment.deliveredAt);
  assert.deepEqual(delivered.pipeline, { applied: true }, 'a clean pre-check moves the order to Delivered through the pipeline');
  const after = await getPipelineRecord(f.env, ADMIN, 'orders', 'order-1');
  assert.equal(after.stage.key, 'delivered');assert.equal(after.stage.revision, before.stage.revision + 1);
  assert.equal(after.chain.steps.find(s => s.team === 'shipping').status, 'done');
  assert.equal(f.ops.prepare('SELECT COUNT(*) n FROM ops_stage_prechecks WHERE applied=0').get().n, 0, 'a skipped advance never records a refused pre-check against the user');
  // A shipping agent whose team step is not active is told to confirm in the order, and nothing is recorded.
  const other = await ship(f, SHIP_A, { action: 'create', orderId: 'order-2' });
  const agent = await ship(f, SHIP_A, { action: 'update', shipmentId: other.shipment.id, expectedRevision: 1, changes: { status: 'delivered' } });
  assert.equal(agent.pipeline.applied, false);assert.equal(agent.pipeline.reason, 'not_permitted');assert.ok(agent.pipeline.message);
  assert.equal(f.ops.prepare('SELECT COUNT(*) n FROM ops_stage_prechecks WHERE applied=0').get().n, 0);
  const again = await ship(f, SHIP_A, { action: 'update', shipmentId: other.shipment.id, expectedRevision: 2, changes: { status: 'in_transit' } });
  assert.equal(again.shipment.deliveredAt, null);assert.equal(again.pipeline, null);
  // A manager whose pre-check has a warning (no tracking on the source order) is sent to the order to acknowledge it.
  const before2 = await getPipelineRecord(f.env, ADMIN, 'orders', 'order-2');
  const warned = await ship(f, ADMIN, { action: 'update', shipmentId: other.shipment.id, expectedRevision: 3, changes: { status: 'delivered' } });
  assert.equal(warned.pipeline.reason, 'needs_acknowledgement');assert.match(warned.pipeline.message, /Open the order/);
  assert.equal((await getPipelineRecord(f.env, ADMIN, 'orders', 'order-2')).stage.revision, before2.stage.revision);
  assert.equal(f.ops.prepare('SELECT COUNT(*) n FROM ops_stage_prechecks WHERE applied=0').get().n, 0);
  const claims = events(f).filter(e => e.action === 'logistics_shipment_updated' && /Claim:/.test(e.detail));
  assert.equal(claims.length, 6);
});

test('suppliers keep only a contact-present flag, enforce unique names and revisions', async t => {
  const f = fixture(t);await teams(f);
  await rejects(supplier(f, SHIP_A, { action: 'create', changes: { name: 'Example Yard' } }), 403, 'LOGISTICS_FORBIDDEN');
  const created = await supplier(f, BUY_A, { action: 'create', changes: { name: 'Example Yard', region: 'Midwest', specialties: ['engine_assemblies', 'transmissions', 'engine_assemblies'], sourceSupplierId: 'src-sup-1' } });
  assert.deepEqual(created.supplier.specialties, ['engine_assemblies', 'transmissions']);assert.equal(created.supplier.hasContact, true);assert.equal(created.supplier.linkedToSource, true);
  const quiet = await supplier(f, BS_MGR, { action: 'create', changes: { name: 'Example Quiet Yard', sourceSupplierId: 'src-sup-2' } });
  assert.equal(quiet.supplier.hasContact, false);
  await rejects(supplier(f, BUY_A, { action: 'create', changes: { name: 'example yard' } }), 409, 'LOGISTICS_DUPLICATE');
  await rejects(supplier(f, BUY_A, { action: 'create', changes: { name: 'Ghost Yard', sourceSupplierId: 'src-missing' } }), 400);
  await rejects(supplier(f, BUY_A, { action: 'create', changes: { name: 'Odd Yard', specialties: ['spaceships'] } }), 400);
  await rejects(supplier(f, BUY_A, { action: 'create', changes: { name: 'Contact Yard', email: 'x@example.invalid' } }), 400);
  const updated = await supplier(f, BUY_A, { action: 'update', supplierId: created.supplier.id, expectedRevision: 1, changes: { status: 'paused' } });
  assert.equal(updated.supplier.status, 'paused');assert.equal(updated.supplier.revision, 2);
  await rejects(supplier(f, BUY_A, { action: 'update', supplierId: created.supplier.id, expectedRevision: 1, changes: { region: 'West' } }), 409, 'LOGISTICS_CONFLICT');
  await rejects(supplier(f, BUY_A, { action: 'update', supplierId: created.supplier.id, expectedRevision: 2, changes: { name: 'Example Quiet Yard' } }), 409, 'LOGISTICS_DUPLICATE');
  const stored = JSON.stringify(f.ops.prepare('SELECT * FROM ops_suppliers').all());
  assert.doesNotMatch(stored, /yard@example\.invalid|private supplier note/);
  const { shipment } = await ship(f, SHIP_A, { action: 'create', orderId: 'order-1', changes: { supplierId: created.supplier.id } });
  assert.equal(shipment.supplierName, 'Example Yard');
  await rejects(ship(f, SHIP_A, { action: 'create', orderId: 'order-2', changes: { supplierId: 'missing' } }), 400);
});

test('audit events never contain tracking, notes, addresses, proof of delivery or supplier contacts', async t => {
  const f = fixture(t);await teams(f);
  const sup = await supplier(f, BUY_A, { action: 'create', changes: { name: 'Example Yard', sourceSupplierId: 'src-sup-1' } });
  const { shipment } = await ship(f, SHIP_A, { action: 'create', orderId: 'order-1', changes: { tracking: TRACKING, notes: NOTE, pickupLocation: PICKUP, destination: '200 Example Ave', supplierId: sup.supplier.id } });
  await ship(f, SHIP_A, { action: 'update', shipmentId: shipment.id, expectedRevision: 1, changes: { tracking: 'TRK-FIXTURE-0002', notes: NOTE + ' updated', podReference: 'POD-SECRET-9', status: 'delivered' } });
  const text = JSON.stringify(events(f));
  for (const secret of [TRACKING, 'TRK-FIXTURE-0002', NOTE, PICKUP, '200 Example Ave', 'POD-SECRET-9', 'yard@example.invalid', EMAIL]) assert.ok(!text.includes(secret), 'event text leaked ' + secret);
  const update = events(f).find(e => e.action === 'logistics_shipment_updated');
  assert.match(update.detail, /tracking reference, notes, proof of delivery|status/);
  assert.match(update.detail, /Status: Awaiting pickup → Delivered/);
});

test('missing logistics tables give a clear not-set-up state and 503 on writes', async t => {
  const f = fixture(t, { logistics: false });await teams(f);
  const view = await getLogisticsOverview(f.env, SHIP_A);
  assert.equal(view.ready, false);assert.equal(view.message, STORAGE_MESSAGE);assert.deepEqual(view.shipments, []);assert.equal(view.meta.canEdit, true);
  const order = await getOrderShipment(f.env, SHIP_A, 'order-1');
  assert.equal(order.ready, false);assert.equal(order.canCreate, false);
  await rejects(ship(f, SHIP_A, { action: 'create', orderId: 'order-1' }), 503, 'LOGISTICS_STORAGE_UNAVAILABLE');
  await rejects(supplier(f, BUY_A, { action: 'create', changes: { name: 'Example Yard' } }), 503, 'LOGISTICS_STORAGE_UNAVAILABLE');
});

test('HTTP handler routes, enforces methods and content type, and returns storage errors with their message', async t => {
  const f = fixture(t, { logistics: false });await teams(f);
  const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
  const body = async request => request.json();
  const call = (path, init = {}, user = SHIP_A) => { const url = new URL('https://ops.example.invalid' + path); return handleLogisticsApi(new Request(url, init), f.env, user, url, { json, body, headers: new Headers(), verifySession: live(user) }); };
  assert.equal(await call('/api/other'), null);
  const overview = await call('/api/logistics/overview');
  assert.equal(overview.status, 200);assert.equal((await overview.json()).ready, false);
  assert.equal((await call('/api/logistics/overview', { method: 'POST' })).status, 405);
  assert.equal((await call('/api/logistics/shipments')).status, 405);
  assert.equal((await call('/api/logistics/shipments', { method: 'POST', body: '{}', headers: { 'content-type': 'text/plain' } })).status, 415);
  const write = await call('/api/logistics/shipments', { method: 'POST', body: JSON.stringify({ action: 'create', requestId: rid(), orderId: 'order-1' }), headers: { 'content-type': 'application/json' } });
  assert.equal(write.status, 503);assert.equal((await write.json()).error, STORAGE_MESSAGE);
  const denied = await call('/api/logistics/shipments', { method: 'POST', body: JSON.stringify({ action: 'create', requestId: rid(), orderId: 'order-1' }), headers: { 'content-type': 'application/json' } }, SALES_A);
  assert.equal(denied.status, 403);
  assert.equal((await call('/api/logistics/orders/order-1')).status, 200);
  assert.equal((await call('/api/logistics/orders/%E0%A4%A')).status, 400);
  assert.equal((await call('/api/logistics/unknown')).status, 404);
});

test('shipments of manual orders follow the manual order assignment for every role below manager', async t => {
  const f = fixture(t); await teams(f);
  const id = 'manual-order:' + crypto.randomUUID(), now = new Date().toISOString();
  f.ops.prepare("INSERT INTO ops_manual_records(id,module,request_id,actor_id,actor_name,actor_role,payload_hash,record_json,items_json,receipt_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, 'orders', rid(), SALES_A.id, 'A', 'sales', 'a'.repeat(64), JSON.stringify({ id, origin: 'manual', status: 'new', payment_status: 'unpaid', order_number: 'M-1', email: EMAIL }), '[]', '{}', now, now);
  f.ops.prepare("INSERT INTO record_state(module,record_id,assigned_to) VALUES('orders',?,?)").run(id, SALES_A.id);
  const created = await ship(f, ADMIN, { action: 'create', orderId: id, changes: { destination: '12 Example Home St', notes: NOTE, tracking: TRACKING } });
  const source = await ship(f, ADMIN, { action: 'create', orderId: 'order-2' });
  // Agents who cannot read the manual order do not see its shipment at all, in any scope.
  for (const user of [SHIP_A, BUY_A, SUPPORT_A]) {
    await rejects(getOrderShipment(f.env, user, id), 404);
    for (const scope of ['all', 'mine']) {
      const view = await getLogisticsOverview(f.env, user, { scope });
      assert.ok(!view.shipments.some(item => item.orderId === id), user.id + ' ' + scope);
      assert.doesNotMatch(JSON.stringify(view), /Example Home St|Gate code|TRK-FIXTURE/);
    }
    assert.ok((await getLogisticsOverview(f.env, user)).shipments.some(item => item.orderId === 'order-2'), 'source orders stay listed');
  }
  // Edits and task ticks re-check that the order is readable.
  await rejects(ship(f, SHIP_A, { action: 'update', shipmentId: created.shipment.id, expectedRevision: 1, changes: { destination: 'changed by agent' } }), 404);
  await rejects(ship(f, BUY_A, { action: 'set_task', shipmentId: created.shipment.id, expectedRevision: 1, task: 'quality_checked', done: true }), 404);
  assert.equal(f.ops.prepare('SELECT destination,revision FROM ops_shipments WHERE id=?').get(created.shipment.id).destination, '12 Example Home St');
  assert.equal(f.ops.prepare("SELECT status FROM ops_shipment_tasks WHERE shipment_id=? AND task_key='quality_checked'").get(created.shipment.id).status, 'pending');
  // The assignee, managers-by-role and administrators keep access; reassignment moves it.
  assert.ok((await getLogisticsOverview(f.env, ADMIN)).shipments.some(item => item.orderId === id));
  f.ops.prepare("UPDATE record_state SET assigned_to=? WHERE module='orders' AND record_id=?").run(SHIP_A.id, id);
  assert.ok((await getLogisticsOverview(f.env, SHIP_A)).shipments.some(item => item.orderId === id));
  const ticked = await ship(f, SHIP_A, { action: 'set_task', shipmentId: created.shipment.id, expectedRevision: 1, task: 'quality_checked', done: true });
  assert.equal(ticked.ok, true);
  assert.ok(!(await getLogisticsOverview(f.env, BUY_A)).shipments.some(item => item.orderId === id));
  assert.equal((await ship(f, BUY_A, { action: 'update', shipmentId: source.shipment.id, expectedRevision: 1, changes: { carrier: 'Example carrier' } })).ok, true);
});
