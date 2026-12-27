import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { teamScope, assignmentFor, oversightMeta, getMyWork, getTeamOverview, getTeamSettings, saveTeamSettings, listWorkRules, mutateWorkRule, validateRule, alertCursor, nextAlertCursor, getAlerts, isoTime, businessDayStart, TEAM_ASSIGNMENTS } from '../src/oversight.js';

const ADMIN = { id: 'ovs-admin', name: 'Fixture Admin', role: 'admin', is_active: 1 };
const SALES_MGR = { id: 'ovs-sales-manager', name: 'Fixture Sales Manager', role: 'manager', is_active: 1 };
const BS_MGR = { id: 'ovs-bs-manager', name: 'Fixture Buying Manager', role: 'staff', is_active: 1 };
const SALES_A = { id: 'ovs-sales-a', name: 'Fixture Sales A', role: 'sales', is_active: 1 };
const SUPPORT_A = { id: 'ovs-support-a', name: 'Fixture Support A', role: 'staff', is_active: 1 };
const SHIP_A = { id: 'ovs-ship-a', name: 'Fixture Shipping A', role: 'staff', is_active: 1 };
const GONE = { id: 'ovs-gone', name: 'Fixture Inactive', role: 'sales', is_active: 0 };
const PEOPLE = [ADMIN, SALES_MGR, BS_MGR, SALES_A, SUPPORT_A, SHIP_A, GONE];

function fixture(t) {
  const source = new DatabaseSync(':memory:'), ops = new DatabaseSync(':memory:');
  t.after(() => { source.close(); ops.close(); });
  source.exec('CREATE TABLE users(id TEXT PRIMARY KEY,name TEXT,role TEXT,is_active INTEGER); CREATE TABLE parts_requests(id TEXT PRIMARY KEY,created_at TEXT); CREATE TABLE orders(id TEXT PRIMARY KEY,order_number TEXT,created_at TEXT);');
  for (const p of PEOPLE) source.prepare('INSERT INTO users VALUES(?,?,?,?)').run(p.id, p.name, p.role, p.is_active);
  for (const file of ['schema.sql', 'crm-schema.sql', 'collaboration-schema.sql', 'oversight-schema.sql']) ops.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  const calls = [];
  const bind = (db, name) => ({
    prepare(query) {
      const bound = values => ({
        bind: (...params) => bound(params),
        async first() { calls.push({ name, query }); return db.prepare(query).get(...values) || null; },
        async all() { calls.push({ name, query }); return { results: db.prepare(query).all(...values) }; },
        async run() { calls.push({ name, query }); if (name === 'READ') throw new Error('Source writes are forbidden'); return { meta: { changes: db.prepare(query).run(...values).changes } }; },
        _exec() { if (name === 'READ') throw new Error('Source writes are forbidden'); return db.prepare(query).run(...values); }
      });
      return bound([]);
    },
    async batch(statements) { db.exec('BEGIN IMMEDIATE'); try { for (const s of statements) s._exec(); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; } return statements.map(() => ({ success: true })); }
  });
  const env = { OPS: bind(ops, 'OPS'), READ: bind(source, 'READ') };
  return { env, ops, source, calls };
}
const live = user => async () => user;
async function rejects(promise, status, code) { await assert.rejects(promise, error => { assert.equal(error.status, status); if (code) assert.equal(error.code, code); assert.equal(error.oversight, true); return true; }); }
async function assignTeams(f, members) {
  const settings = await getTeamSettings(f.env, ADMIN);
  return saveTeamSettings(f.env, ADMIN, { requestId: crypto.randomUUID(), expectedRevision: settings.revision, members }, { verifySession: live(ADMIN) });
}
const standardTeams = f => assignTeams(f, [
  { userId: SALES_MGR.id, assignment: 'sales_manager' }, { userId: BS_MGR.id, assignment: 'buying_shipping_manager' },
  { userId: SALES_A.id, assignment: 'sales_agent' }, { userId: SUPPORT_A.id, assignment: 'support_agent' }, { userId: SHIP_A.id, assignment: 'shipping_agent' }
]);

test('oversight schema seeds config and four measurable starter rules and is safe to re-apply', t => {
  const f = fixture(t);
  f.ops.exec(readFileSync(new URL('../oversight-schema.sql', import.meta.url), 'utf8'));
  assert.equal(f.ops.prepare('SELECT revision FROM ops_team_config WHERE id=1').get().revision, 0);
  const rules = f.ops.prepare('SELECT id,check_kind,threshold,enabled FROM ops_work_rules ORDER BY id').all().map(r => ({ ...r }));
  assert.deepEqual(rules.map(r => r.check_kind).sort(), ['discount_approval_percent', 'lead_response_minutes', 'no_card_numbers', 'status_before_logout']);
  assert.equal(rules.find(r => r.check_kind === 'lead_response_minutes').threshold, 30);
  assert.throws(() => f.ops.prepare("INSERT INTO ops_team_members VALUES('x','marketing',0,'t','t')").run());
  assert.throws(() => f.ops.prepare("INSERT INTO ops_team_members VALUES('x','sales',2,'t','t')").run());
});

test('team scope separates agents, managers and administrators with a Sales role fallback', () => {
  assert.deepEqual(teamScope(ADMIN, []).managed, ['sales', 'support', 'buying', 'shipping']);
  const mgr = teamScope(BS_MGR, [{ user_id: BS_MGR.id, team: 'buying', is_manager: 1 }, { user_id: BS_MGR.id, team: 'shipping', is_manager: 1 }]);
  assert.deepEqual(mgr.managed, ['buying', 'shipping']); assert.equal(mgr.isManager, true);
  const agent = teamScope(SUPPORT_A, [{ user_id: SUPPORT_A.id, team: 'support', is_manager: 0 }]);
  assert.deepEqual(agent.teams, ['support']); assert.deepEqual(agent.managed, []);
  assert.deepEqual(teamScope(SALES_A, []).teams, ['sales']); assert.equal(teamScope(SALES_A, []).fallback, true);
  assert.deepEqual(teamScope(SUPPORT_A, []).teams, []);
  assert.deepEqual(teamScope(SALES_A, [{ user_id: 'someone-else', team: 'support', is_manager: 1 }]).managed, []);
  assert.equal(assignmentFor([{ team: 'shipping', is_manager: 1 }, { team: 'buying', is_manager: 1 }]), 'buying_shipping_manager');
  assert.equal(assignmentFor([]), '');
  assert.equal(assignmentFor([{ team: 'sales', is_manager: 1 }, { team: 'support', is_manager: 0 }]), 'custom');
  assert.deepEqual(Object.keys(TEAM_ASSIGNMENTS).filter(k => k.endsWith('_manager')).map(k => TEAM_ASSIGNMENTS[k].label), ['Sales Manager', 'Support Manager', 'Buying & Shipping Manager']);
});

test('only an administrator with a live session can assign teams; saves are revisioned, audited and idempotent', async t => {
  const f = fixture(t);
  await rejects(getTeamSettings(f.env, SALES_MGR), 403, 'OVERSIGHT_FORBIDDEN');
  await rejects(saveTeamSettings(f.env, SALES_MGR, { requestId: crypto.randomUUID(), expectedRevision: 0, members: [] }, { verifySession: live(SALES_MGR) }), 403);
  const requestId = crypto.randomUUID(), input = { requestId, expectedRevision: 0, members: [{ userId: SALES_MGR.id, assignment: 'sales_manager' }, { userId: BS_MGR.id, assignment: 'buying_shipping_manager' }] };
  await rejects(saveTeamSettings(f.env, ADMIN, input), 401, 'OVERSIGHT_SESSION_CHANGED');
  await rejects(saveTeamSettings(f.env, ADMIN, input, { verifySession: live({ ...ADMIN, role: 'manager' }) }), 403, 'OVERSIGHT_SESSION_CHANGED');
  await rejects(saveTeamSettings(f.env, ADMIN, { ...input, members: [{ userId: GONE.id, assignment: 'sales_agent' }] }, { verifySession: live(ADMIN) }), 400);
  await rejects(saveTeamSettings(f.env, ADMIN, { ...input, members: [{ userId: SALES_A.id, assignment: 'ceo' }] }, { verifySession: live(ADMIN) }), 400);
  await rejects(saveTeamSettings(f.env, ADMIN, { ...input, members: [{ userId: SALES_A.id, assignment: '' }, { userId: SALES_A.id, assignment: 'sales_agent' }] }, { verifySession: live(ADMIN) }), 400);
  await rejects(saveTeamSettings(f.env, ADMIN, { ...input, extra: true }, { verifySession: live(ADMIN) }), 400);
  assert.equal(f.ops.prepare('SELECT COUNT(*) n FROM ops_team_members').get().n, 0);
  const saved = await saveTeamSettings(f.env, ADMIN, input, { verifySession: live(ADMIN) });
  assert.deepEqual({ revision: saved.revision, replayed: saved.replayed }, { revision: 1, replayed: false });
  assert.deepEqual(f.ops.prepare('SELECT user_id,team,is_manager FROM ops_team_members ORDER BY user_id,team').all().map(r => ({ ...r })), [
    { user_id: BS_MGR.id, team: 'buying', is_manager: 1 }, { user_id: BS_MGR.id, team: 'shipping', is_manager: 1 }, { user_id: SALES_MGR.id, team: 'sales', is_manager: 1 }]);
  assert.equal((await saveTeamSettings(f.env, ADMIN, input, { verifySession: live(ADMIN) })).replayed, true);
  await rejects(saveTeamSettings(f.env, ADMIN, { ...input, requestId: crypto.randomUUID() }, { verifySession: live(ADMIN) }), 409, 'OVERSIGHT_REVISION_CONFLICT');
  const audit = f.ops.prepare("SELECT actor_id,module,record_id,detail FROM events WHERE action='team_members_changed'").all();
  assert.equal(audit.length, 1); assert.equal(audit[0].actor_id, ADMIN.id); assert.equal(audit[0].module, 'oversight'); assert.deepEqual(JSON.parse(audit[0].detail), { revision: 1, assignments: 2, managers: 2 });
  const settings = await getTeamSettings(f.env, ADMIN);
  assert.equal(settings.revision, 1);
  assert.equal(settings.staff.find(p => p.id === BS_MGR.id).assignment, 'buying_shipping_manager');
  assert.ok(!settings.staff.some(p => p.id === GONE.id));
  await saveTeamSettings(f.env, ADMIN, { requestId: crypto.randomUUID(), expectedRevision: 1, members: [{ userId: BS_MGR.id, assignment: '' }] }, { verifySession: live(ADMIN) });
  assert.equal(f.ops.prepare('SELECT COUNT(*) n FROM ops_team_members WHERE user_id=?').get(BS_MGR.id).n, 0);
  assert.equal(f.ops.prepare('SELECT COUNT(*) n FROM ops_team_members WHERE user_id=?').get(SALES_MGR.id).n, 1, 'members not listed in a save keep their assignment');
});

test('managers see only their own teams, administrators see everyone and agents cannot open team work', async t => {
  const f = fixture(t); await standardTeams(f);
  const today = new Date().toISOString();
  f.ops.prepare("INSERT INTO record_state(module,record_id,status,assigned_to) VALUES('leads','L1','unreviewed',?),('leads','L2','in_progress',?),('leads','L3','closed',?),('orders','O1','in_progress',?)").run(SALES_A.id, SALES_A.id, SALES_A.id, SHIP_A.id);
  f.ops.prepare("INSERT INTO events(id,actor_id,action,created_at) VALUES('e1',?,'note_added',?),('e2',?,'workflow_status_changed',?)").run(SALES_A.id, today, SALES_A.id, today);
  const sales = await getTeamOverview(f.env, SALES_MGR);
  assert.deepEqual(sales.agents.map(a => a.id), [SALES_A.id]);
  assert.deepEqual({ open: sales.agents[0].leadsOpen, unreviewed: sales.agents[0].leadsUnreviewed, today: sales.agents[0].todayActions }, { open: 2, unreviewed: 1, today: 2 });
  const bs = await getTeamOverview(f.env, BS_MGR);
  assert.deepEqual(bs.agents.map(a => a.id), [SHIP_A.id]); assert.equal(bs.agents[0].ordersOpen, 1);
  const all = await getTeamOverview(f.env, ADMIN);
  assert.equal(all.scope, 'all'); assert.deepEqual(all.agents.map(a => a.id).sort(), [ADMIN, SALES_MGR, BS_MGR, SALES_A, SUPPORT_A, SHIP_A].map(p => p.id).sort());
  await rejects(getTeamOverview(f.env, SALES_A), 403, 'OVERSIGHT_FORBIDDEN');
  await rejects(getTeamOverview(f.env, SUPPORT_A), 403, 'OVERSIGHT_FORBIDDEN');
  await rejects(getTeamOverview(f.env, { ...SALES_A, role: 'customer' }), 403);
  const meta = await oversightMeta(f.env, SALES_MGR);
  assert.deepEqual({ canViewTeam: meta.canViewTeam, canManage: meta.canManage, managed: meta.managedTeams }, { canViewTeam: true, canManage: false, managed: ['sales'] });
  assert.equal((await oversightMeta(f.env, SALES_A)).canViewTeam, false);
  assert.equal((await oversightMeta(f.env, ADMIN)).canManage, true);
  assert.equal(JSON.stringify(all).includes('email'), false);
});

test('my work lists only the signed-in agent assignments, handoffs, follow-ups and today activity', async t => {
  const f = fixture(t); await standardTeams(f);
  const now = new Date().toISOString(), past = '2020-01-01T00:00:00.000Z';
  f.ops.prepare("INSERT INTO record_state(module,record_id,status,assigned_to) VALUES('leads','L1','unreviewed',?),('orders','O1','in_progress',?),('leads','L9','unreviewed',?)").run(SALES_A.id, SALES_A.id, SUPPORT_A.id);
  f.ops.prepare("INSERT INTO ops_deal_handoffs(id,module,record_id,department,status,assigned_to,assigned_name,revision,last_request_id,created_by,created_at,updated_at) VALUES('h1','orders','O1','support','queued',?,'Support',1,'r','x',?,?)").run(SUPPORT_A.id, now, now);
  f.ops.prepare("INSERT INTO ops_crm_followups(id,module,record_id,kind,title,due_at,revision,last_request_id,created_by,updated_by,created_at,updated_at) VALUES('f1','leads','L1','call','Call back',?,1,'r',?,?,?,?),('f2','leads','L1','task','Later',?,1,'r',?,?,?,?)").run(past, SALES_A.id, SALES_A.id, now, now, '2099-01-01T00:00:00.000Z', SALES_A.id, SALES_A.id, now, now);
  f.ops.prepare("INSERT INTO events(id,actor_id,action,module,record_id,created_at) VALUES('e1',?,'note_added','leads','L1',?),('e2',?,'note_added','leads','L1',?),('e3',?,'note_added','leads','L9',?)").run(SALES_A.id, now, SALES_A.id, '2001-01-01T00:00:00.000Z', SUPPORT_A.id, now);
  const mine = await getMyWork(f.env, SALES_A);
  assert.deepEqual(mine.teams, ['sales']);
  assert.deepEqual({ leads: mine.counts.leadsOpen, orders: mine.counts.ordersOpen, followups: mine.counts.followups, overdue: mine.counts.overdueFollowups, handoffs: mine.counts.handoffs, today: mine.counts.todayActions }, { leads: 1, orders: 1, followups: 2, overdue: 1, handoffs: 0, today: 1 });
  assert.deepEqual(mine.records.map(r => r.record_id).sort(), ['L1', 'O1']);
  const support = await getMyWork(f.env, SUPPORT_A);
  assert.deepEqual(support.handoffs.map(h => h.id), ['h1']); assert.deepEqual(support.records.map(r => r.record_id), ['L9']);
  assert.ok(mine.dayStart <= now);
  assert.equal(businessDayStart(Date.parse('2026-11-15T20:00:00.000Z')), '2026-11-15T18:30:00.000Z');
  assert.equal(businessDayStart(Date.parse('2026-11-15T10:00:00.000Z')), '2026-11-14T18:30:00.000Z');
});

test('work rules: everyone reads enabled rules, administrators create, edit and disable with validation and audit', async t => {
  const f = fixture(t);
  const agentView = await listWorkRules(f.env, SUPPORT_A);
  assert.equal(agentView.canManage, false); assert.equal(agentView.rules.length, 4);
  assert.deepEqual(agentView.rules.filter(r => r.appliesToMe).map(r => r.team), ['all', 'all']);
  assert.ok(agentView.policies.length > 0 && agentView.policies.every(p => p.id && p.title && !('content' in p)));
  const rule = { title: 'Confirm VIN before quoting', description: 'Every quote must reference a confirmed VIN.', team: 'sales', severity: 'warning', checkKind: 'manual', threshold: null, enabled: true };
  assert.throws(() => validateRule({ ...rule, title: 'ab' }), /title/);
  assert.throws(() => validateRule({ ...rule, team: 'marketing' }));
  assert.throws(() => validateRule({ ...rule, severity: 'fatal' }));
  assert.throws(() => validateRule({ ...rule, checkKind: 'lead_response_minutes', threshold: null }), /limit/);
  assert.throws(() => validateRule({ ...rule, checkKind: 'discount_approval_percent', threshold: 101 }));
  assert.throws(() => validateRule({ ...rule, threshold: 5 }), /does not use a limit/);
  assert.throws(() => validateRule({ ...rule, enabled: 'yes' }));
  assert.throws(() => validateRule({ ...rule, owner: 'x' }), /unsupported/);
  assert.equal(validateRule({ ...rule, checkKind: 'lead_response_minutes', threshold: 15 }).threshold, 15);
  await rejects(mutateWorkRule(f.env, SALES_MGR, { action: 'create', requestId: crypto.randomUUID(), rule }, { verifySession: live(SALES_MGR) }), 403, 'OVERSIGHT_FORBIDDEN');
  const requestId = crypto.randomUUID();
  await rejects(mutateWorkRule(f.env, ADMIN, { action: 'create', requestId, rule }), 401);
  const created = await mutateWorkRule(f.env, ADMIN, { action: 'create', requestId, rule }, { verifySession: live(ADMIN) });
  assert.equal(created.rule.revision, 1); assert.equal(created.rule.title, rule.title);
  assert.equal((await mutateWorkRule(f.env, ADMIN, { action: 'create', requestId, rule }, { verifySession: live(ADMIN) })).replayed, true);
  const update = { action: 'update', requestId: crypto.randomUUID(), id: created.rule.id, expectedRevision: 1, rule: { ...rule, enabled: false } };
  const disabled = await mutateWorkRule(f.env, ADMIN, update, { verifySession: live(ADMIN) });
  assert.deepEqual({ revision: disabled.rule.revision, enabled: disabled.rule.enabled }, { revision: 2, enabled: false });
  assert.equal((await mutateWorkRule(f.env, ADMIN, update, { verifySession: live(ADMIN) })).replayed, true);
  await rejects(mutateWorkRule(f.env, ADMIN, { ...update, requestId: crypto.randomUUID() }, { verifySession: live(ADMIN) }), 409, 'OVERSIGHT_REVISION_CONFLICT');
  await rejects(mutateWorkRule(f.env, ADMIN, { ...update, id: 'rule-missing', expectedRevision: 1, requestId: crypto.randomUUID() }, { verifySession: live(ADMIN) }), 404);
  await rejects(mutateWorkRule(f.env, ADMIN, { action: 'delete', requestId: crypto.randomUUID() }, { verifySession: live(ADMIN) }), 400);
  assert.equal((await listWorkRules(f.env, SALES_A)).rules.length, 4, 'disabled rules are hidden from agents');
  assert.equal((await listWorkRules(f.env, ADMIN)).rules.length, 5, 'administrators see disabled rules');
  assert.deepEqual(f.ops.prepare("SELECT action FROM events WHERE module='oversight' ORDER BY created_at,action").all().map(r => r.action).sort(), ['work_rule_created', 'work_rule_disabled']);
});

test('alert cursor validation, clamping and saturation-aware advance', () => {
  const now = Date.parse('2026-12-01T12:00:00.000Z');
  assert.deepEqual(alertCursor(undefined, now), { start: true, cursor: '2026-12-01T12:00:00.000Z' });
  assert.deepEqual(alertCursor('', now).start, true);
  for (const bad of ['yesterday', '2026-12-01 10:00:00', '2026-12-01T10:00:00+05:30', 'x'.repeat(50), 42]) assert.throws(() => alertCursor(bad, now), error => error.status === 400 && error.oversight === true);
  assert.equal(alertCursor('2026-12-01T11:59:00.000Z', now).cursor, '2026-12-01T11:59:00.000Z');
  assert.equal(alertCursor('2020-01-01T00:00:00Z', now).cursor, '2026-12-01T06:00:00.000Z', 'old cursors clamp to six hours');
  assert.equal(alertCursor('2030-01-01T00:00:00Z', now).cursor, '2026-12-01T12:00:00.000Z', 'future cursors clamp to now');
  const cursor = '2026-12-01T10:00:00.000Z', at = m => new Date(Date.parse(cursor) + m * 60000).toISOString();
  assert.equal(nextAlertCursor(cursor, []), cursor);
  assert.equal(nextAlertCursor(cursor, [{ items: [{ at: at(1) }, { at: at(5) }] }, { items: [{ at: at(3) }] }]), at(5));
  const saturated = { items: Array.from({ length: 20 }, (_, i) => ({ at: at(i < 19 ? 1 : 2) })) };
  assert.equal(nextAlertCursor(cursor, [saturated, { items: [{ at: at(9) }] }]), at(2), 'a full source caps the cursor so later items are not skipped');
  assert.equal(isoTime('2026-12-01 10:05:00'), '2026-12-01T10:05:00.000Z');
  assert.equal(isoTime('not a time'), '');
});

test('alerts follow team scope: leads to Sales, orders to Sales/Buying/Shipping, handoffs and messages to their owners', async t => {
  const f = fixture(t); await standardTeams(f);
  const base = Date.now() - 60000, iso = ms => new Date(ms).toISOString(), sql = ms => iso(ms).slice(0, 19).replace('T', ' ');
  const cursor = iso(base);
  f.source.prepare('INSERT INTO parts_requests VALUES(?,?),(?,?)').run('old-lead', sql(base - 600000), 'new-lead', sql(base + 10000));
  f.source.prepare('INSERT INTO orders VALUES(?,?,?)').run('new-order', 'AU-1001', sql(base + 20000));
  f.ops.prepare("INSERT INTO record_state(module,record_id,status,assigned_to) VALUES('leads','new-lead','unreviewed',?)").run(SALES_A.id);
  f.ops.prepare("INSERT INTO ops_deal_handoffs(id,module,record_id,department,status,assigned_to,assigned_name,revision,last_request_id,created_by,created_at,updated_at) VALUES('h1','orders','new-order','support','queued',?,'S',1,'r','x',?,?)").run(SUPPORT_A.id, iso(base + 30000), iso(base + 30000));
  f.ops.prepare("INSERT INTO ops_record_messages(id,module,record_id,actor_id,actor_name,actor_role,body,request_id,created_at) VALUES('m1','leads','new-lead',?,'Fixture Sales Manager','manager','Please call','00000000-0000-4000-8000-000000000001',?),('m2','leads','new-lead',?,'Fixture Sales A','sales','Calling now','00000000-0000-4000-8000-000000000002',?)").run(SALES_MGR.id, iso(base + 40000), SALES_A.id, iso(base + 41000));
  const kinds = r => r.alerts.map(a => a.key);
  const salesAlerts = await getAlerts(f.env, SALES_A, cursor);
  assert.deepEqual(kinds(salesAlerts), ['lead:new-lead', 'order:new-order', 'message:m1'], 'Sales sees new leads, orders and others\' messages on its records, not its own');
  assert.equal(salesAlerts.cursor, iso(base + 40000));
  assert.ok(salesAlerts.alerts.every(a => !JSON.stringify(a).includes('Please call')), 'message bodies are never sent');
  assert.deepEqual(kinds(await getAlerts(f.env, SUPPORT_A, cursor)), ['handoff:h1']);
  assert.deepEqual(kinds(await getAlerts(f.env, SHIP_A, cursor)), ['order:new-order']);
  assert.deepEqual(kinds(await getAlerts(f.env, SALES_MGR, cursor)), ['lead:new-lead', 'order:new-order', 'message:m2']);
  assert.deepEqual(kinds(await getAlerts(f.env, ADMIN, cursor)), ['lead:new-lead', 'order:new-order', 'message:m1', 'message:m2']);
  const start = await getAlerts(f.env, SALES_A, null);
  assert.deepEqual(start.alerts, []); assert.ok(Date.parse(start.cursor) >= base);
  const next = await getAlerts(f.env, SALES_A, salesAlerts.cursor);
  assert.ok(next.alerts.every(a => salesAlerts.alerts.some(b => b.key === a.key)), 'the next poll repeats at most boundary items, which clients de-duplicate by key');
  assert.ok(!f.calls.some(c => c.name === 'READ' && !/^SELECT\b/.test(c.query)));
  await rejects(getAlerts(f.env, SALES_A, 'not-a-cursor'), 400);
});

test('alerts and my work degrade when the oversight migration has not been applied', async t => {
  const source = new DatabaseSync(':memory:'), ops = new DatabaseSync(':memory:'); t.after(() => { source.close(); ops.close(); });
  ops.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  source.exec('CREATE TABLE users(id TEXT,name TEXT,role TEXT,is_active INTEGER); CREATE TABLE parts_requests(id TEXT,created_at TEXT); CREATE TABLE orders(id TEXT,order_number TEXT,created_at TEXT)');
  const bind = db => ({ prepare: q => { const b = v => ({ bind: (...p) => b(p), first: async () => db.prepare(q).get(...v) || null, all: async () => ({ results: db.prepare(q).all(...v) }) }); return b([]); } });
  const env = { OPS: bind(ops), READ: bind(source) };
  const meta = await oversightMeta(env, SALES_A);
  assert.deepEqual({ ready: meta.storageReady, teams: meta.teams, read: meta.canRead }, { ready: false, teams: ['sales'], read: true });
  const mine = await getMyWork(env, SALES_A);
  assert.deepEqual({ handoffs: mine.counts.handoffs, followups: mine.counts.followups, sources: mine.sources }, { handoffs: null, followups: null, sources: { handoffs: false, followups: false } });
  const alerts = await getAlerts(env, SALES_A, new Date(Date.now() - 1000).toISOString());
  assert.deepEqual(alerts.unavailable, ['handoffs', 'messages']);
  await rejects(listWorkRules(env, SALES_A), 503, 'OVERSIGHT_STORAGE_UNAVAILABLE');
  await rejects(getTeamSettings(env, ADMIN), 503, 'OVERSIGHT_STORAGE_UNAVAILABLE');
});

test('alert polling compares raw timestamps so every query is an index range scan', async t => {
  const f = fixture(t); await standardTeams(f);
  const base = Date.now() - 60000, iso = ms => new Date(ms).toISOString(), sql = ms => iso(ms).slice(0, 19).replace('T', ' ');
  f.source.exec('CREATE INDEX parts_requests_by_created ON parts_requests(created_at); CREATE INDEX orders_by_created ON orders(created_at);');
  // Source rows normally use "YYYY-MM-DD HH:MM:SS"; a row stored in ISO form is still compared by its real time.
  f.source.prepare('INSERT INTO parts_requests VALUES(?,?),(?,?),(?,?)').run('old-lead', sql(base - 600000), 'new-lead', sql(base + 10000), 'iso-old-lead', iso(base - 5000));
  f.source.prepare('INSERT INTO orders VALUES(?,?,?)').run('new-order', 'AU-1001', sql(base + 20000));
  f.ops.prepare("INSERT INTO ops_record_messages(id,module,record_id,actor_id,actor_name,actor_role,body,request_id,created_at) VALUES('m1','leads','new-lead',?,'Fixture Sales Manager','manager','Please call','00000000-0000-4000-8000-000000000001',?),('m0','leads','new-lead',?,'Fixture Sales Manager','manager','Old','00000000-0000-4000-8000-000000000003',?)").run(SALES_MGR.id, iso(base + 40000), SALES_MGR.id, iso(base - 1000));
  f.calls.length = 0;
  const alerts = await getAlerts(f.env, ADMIN, iso(base));
  assert.deepEqual(alerts.alerts.map(a => a.key), ['lead:new-lead', 'order:new-order', 'message:m1']);
  const polled = f.calls.filter(c => /^SELECT/.test(c.query));
  assert.ok(polled.length >= 3);
  for (const call of polled) assert.doesNotMatch(call.query, /datetime\(|julianday\(/, call.query);
  // Query plans: the message poll uses the time index, and the source polls use a created_at index when one exists.
  const plan = (db, query) => db.prepare('EXPLAIN QUERY PLAN ' + query).all().map(row => row.detail).join(' | ');
  const messageQuery = polled.find(c => c.name === 'OPS' && /ops_record_messages/.test(c.query)).query;
  assert.match(plan(f.ops, messageQuery), /USING (?:COVERING )?INDEX ops_record_messages_by_created/);
  for (const call of polled.filter(c => c.name === 'READ')) assert.match(plan(f.source, call.query), /SEARCH .* USING (?:COVERING )?INDEX (?:parts_requests|orders)_by_created/, call.query);
  assert.doesNotMatch(plan(f.ops, messageQuery), /SCAN m\b/);
});

test('a call-back reminder reaches only the person who set it, once its time has come, and never repeats its note', async t => {
  const f = fixture(t); await standardTeams(f);
  const now = Date.now(), iso = ms => new Date(ms).toISOString(), cursor = iso(now - 120000);
  const row = "INSERT INTO ops_crm_followups(id,module,record_id,kind,title,note,due_at,status,revision,last_request_id,created_by,updated_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,1,'r',?,?,?,?)";
  f.ops.prepare(row).run('due', 'leads', 'L1', 'call', 'Call back lead L1', 'secret note', iso(now - 60000), 'open', SALES_A.id, SALES_A.id, iso(now - 3600000), iso(now - 3600000));
  f.ops.prepare(row).run('later', 'leads', 'L1', 'call', 'Call back later', '', iso(now + 3600000), 'open', SALES_A.id, SALES_A.id, iso(now), iso(now));
  f.ops.prepare(row).run('done', 'leads', 'L1', 'call', 'Done already', '', iso(now - 60000), 'completed', SALES_A.id, SALES_A.id, iso(now), iso(now));
  f.ops.prepare(row).run('other', 'leads', 'L1', 'call', 'Someone else', '', iso(now - 60000), 'open', SUPPORT_A.id, SUPPORT_A.id, iso(now), iso(now));
  const mine = (await getAlerts(f.env, SALES_A, cursor)).alerts.filter(a => a.kind === 'reminder');
  assert.deepEqual(mine.map(a => a.key), ['reminder:due:' + iso(now - 60000)]);
  assert.equal(mine[0].title, 'Reminder: Call back lead L1'); assert.equal(mine[0].recordId, 'L1');
  assert.ok(!JSON.stringify(mine).includes('secret note'), 'the note stays in the CRM');
  assert.deepEqual((await getAlerts(f.env, SUPPORT_A, cursor)).alerts.filter(a => a.kind === 'reminder').map(a => a.key), ['reminder:other:' + iso(now - 60000)]);
});
