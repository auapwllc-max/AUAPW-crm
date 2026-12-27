import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import {
  OWNER_SECRETS, JUSTCALL_SMS_URL, LIMITS, CALL_SUPPORT, HEALTH_SCHEMAS, secretStatus, sendingReadiness, sendJustCallSms,
  readOwnerSettings, saveOwnerSettings, buildOwnerReport, ownerReportText, escalationText, checkEscalations, rateDecision,
  deliverOwnerAlerts, sendOwnerReportNow, recordShiftReport, closeBusinessDay, getShiftReports, getOwnerStatus,
  getOwnerReportPreview, getSystemHealth, runOwnerAlertCron, onPrecheckRecorded, ownerAlertsMeta, staffLabel, businessDay
} from '../src/owner-alerts.js';
import { getAlerts } from '../src/oversight.js';

// Synthetic fixtures only. The "customer" values below are planted so the tests can prove
// they never reach an owner report, an SMS body, a response or a log line.
const ADMIN = { id: 'own-admin', name: 'Fixture Owner', role: 'admin', is_active: 1 };
const SALES_MGR = { id: 'own-sales-mgr', name: 'Fixture Salesmanager', role: 'manager', is_active: 1 };
const SHIP_MGR = { id: 'own-ship-mgr', name: 'Fixture Shipmanager', role: 'staff', is_active: 1 };
const AGENT = { id: 'own-agent', name: 'Ravi Fixture', role: 'sales', is_active: 1 };
const OTHER = { id: 'own-other', name: 'Meena Fixture', role: 'staff', is_active: 1 };
const PEOPLE = [ADMIN, SALES_MGR, SHIP_MGR, AGENT, OTHER];
const SECRETS = { JUSTCALL_API_KEY: 'jc-key-SECRET-1234567', JUSTCALL_API_SECRET: 'jc-secret-SECRET-7654321', JUSTCALL_FROM_NUMBER: '+15550001111', OWNER_PHONE: '+919800012345' };
const PII = ['Priya Customer', 'priya.customer@example.invalid', '+1 555 867 5309', '5558675309', '1HGCM82633A004352', '42 Example Lane', 'TRACK-PII-998877', 'Springfield Depot'];
const T0 = Date.parse('2026-12-10T06:00:00.000Z');
const at = minutes => new Date(T0 + minutes * 60000).toISOString();
const live = user => async () => user;

function fixture(t, { schemas = ['schema.sql', 'ai-schema.sql', 'manual-records-schema.sql', 'routing-schema.sql', 'oversight-schema.sql', 'pipeline-schema.sql', 'logistics-schema.sql', 'owner-alerts-schema.sql'], secrets = SECRETS } = {}) {
  const source = new DatabaseSync(':memory:'), ops = new DatabaseSync(':memory:');
  t.after(() => { source.close(); ops.close(); });
  source.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,name TEXT,email TEXT,phone TEXT,role TEXT,is_active INTEGER);
    CREATE TABLE parts_requests(id TEXT PRIMARY KEY,name TEXT,email TEXT,phone TEXT,vin TEXT,address TEXT,created_at TEXT);
    CREATE TABLE orders(id TEXT PRIMARY KEY,order_number TEXT,customer_name TEXT,email TEXT,phone TEXT,tracking_number TEXT,shipping_address TEXT,created_at TEXT);`);
  for (const p of PEOPLE) source.prepare('INSERT INTO users VALUES(?,?,?,?,?,?)').run(p.id, p.name, p.id + '@staff.invalid', '+10000000000', p.role, p.is_active);
  for (const file of schemas) ops.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  const queries = [];
  const bind = (db, name) => ({
    prepare(query) {
      const bound = values => ({
        bind: (...params) => bound(params),
        async first() { queries.push({ name, query }); return db.prepare(query).get(...values) || null; },
        async all() { queries.push({ name, query }); return { results: db.prepare(query).all(...values) }; },
        async run() { queries.push({ name, query }); if (name === 'READ') throw new Error('Source writes are forbidden'); return { meta: { changes: db.prepare(query).run(...values).changes } }; },
        _exec() { if (name === 'READ') throw new Error('Source writes are forbidden'); return db.prepare(query).run(...values); }
      });
      return bound([]);
    },
    async batch(statements) { db.exec('BEGIN IMMEDIATE'); try { for (const s of statements) s._exec(); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; } return statements.map(() => ({ success: true })); }
  });
  const env = { OPS: bind(ops, 'OPS'), READ: bind(source, 'READ'), IDENTITY: bind(source, 'IDENTITY'), ...secrets };
  return { env, ops, source, queries };
}
function fakeFetch({ status = 200, body = '{"status":"success","data":[{"id":1}]}', fail } = {}) {
  const calls = [];
  const fetcher = async (url, init) => { calls.push({ url, init }); if (fail) throw fail; return new Response(body, { status, headers: { 'content-type': 'application/json' } }); };
  return { fetcher, calls };
}
function seedTeams(f) {
  const ins = f.ops.prepare('INSERT INTO ops_team_members(user_id,team,is_manager,updated_by,updated_at) VALUES(?,?,?,?,?)');
  ins.run(SALES_MGR.id, 'sales', 1, 'fixture', at(0)); ins.run(AGENT.id, 'sales', 0, 'fixture', at(0));
  ins.run(SHIP_MGR.id, 'shipping', 1, 'fixture', at(0)); ins.run(OTHER.id, 'shipping', 0, 'fixture', at(0));
}
let precheckN = 0;
function precheck(f, { actor = AGENT.id, record = 'L-1', stage = 'quote_sent', outcome = 'warning', minutes = 0, codes = ['vin_missing'], module = 'leads' } = {}) {
  precheckN++;
  f.ops.prepare("INSERT INTO ops_stage_prechecks(id,request_id,module,record_id,actor_id,actor_role,team,action,from_stage,to_stage,outcome,applied,acknowledged,findings_json,created_at) VALUES(?,?,?,?,?,?,'sales','set_stage','new',?,?,0,0,?,?)")
    .run('pc-' + precheckN, 'rq-' + precheckN, module, record, actor, 'sales', stage, outcome, JSON.stringify(codes.map(code => ({ code, severity: outcome }))), at(minutes));
}
function seedActivity(f) {
  f.source.prepare('INSERT INTO parts_requests VALUES(?,?,?,?,?,?,?)').run('L-100', PII[0], PII[1], PII[2], PII[4], PII[5], '2026-12-10 06:30:00');
  f.source.prepare('INSERT INTO parts_requests VALUES(?,?,?,?,?,?,?)').run('L-101', PII[0], PII[1], PII[3], PII[4], PII[5], '2026-12-10 07:10:00');
  f.source.prepare('INSERT INTO orders VALUES(?,?,?,?,?,?,?,?)').run('O-200', 'AUAPW-PII-1', PII[0], PII[1], PII[2], PII[6], PII[5], '2026-12-10 07:20:00');
  f.ops.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) VALUES(?,?,?,?,'pipeline_stage_changed','leads','L-100','contacted',?,?)").run('ev-1', AGENT.id, AGENT.name, 'sales', 'Stage: New → Contacted. ' + PII[0], at(40));
  f.ops.prepare("INSERT INTO ops_shipments(id,reference,order_id,order_number,part_description,destination,carrier,tracking_reference,status,claim,notes,revision,last_request_id,created_by,updated_by,created_at,updated_at) VALUES('sh-1','SHP-PII00001','O-200','AUAPW-PII-1','Engine',?,'Carrier',?,'exception','damage_found',?,1,'rq','x','x',?,?)").run(PII[7], PII[6], PII[5], at(10), at(50));
  f.ops.prepare('INSERT INTO ops_staff_presence(user_id,user_role,heartbeat_at,lease_expires_at) VALUES(?,?,?,?)').run(AGENT.id, 'sales', at(80), at(100000));
}
async function goAway(f, { alertsEnabled = true, minutes = 0 } = {}) {
  const current = await readOwnerSettings(f.env);
  return saveOwnerSettings(f.env, ADMIN, { expectedRevision: current.revision, away: true, alertsEnabled }, { verifySession: live(ADMIN), now: T0 + minutes * 60000 });
}
function assertNoSecrets(value, label) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  for (const secret of Object.values(SECRETS)) assert.ok(!text.includes(secret), `${label} must not contain a secret or phone number`);
  assert.ok(!text.includes('9800012345'), `${label} must not contain the owner phone`);
}
function captureLogs(t) {
  const lines = [], originals = { log: console.log, error: console.error, warn: console.warn };
  for (const key of Object.keys(originals)) console[key] = (...args) => lines.push(args.map(String).join(' '));
  t.after(() => Object.assign(console, originals));
  return lines;
}

test('owner alerts schema is additive, safe to re-apply and rejects unexpected values', t => {
  const f = fixture(t);
  f.ops.exec(readFileSync(new URL('../owner-alerts-schema.sql', import.meta.url), 'utf8'));
  assert.throws(() => f.ops.prepare("INSERT INTO ops_owner_alert_sends(id,kind,status,created_at) VALUES('x','marketing','sent','t')").run());
  assert.throws(() => f.ops.prepare("INSERT INTO ops_owner_alert_sends(id,kind,status,created_at) VALUES('x','report','delivered','t')").run());
  assert.throws(() => f.ops.prepare("INSERT INTO ops_owner_escalations(id,agent_id,team,event_count,window_start,created_at) VALUES('e','a','marketing',3,'t','t')").run());
  assert.throws(() => f.ops.prepare("INSERT INTO ops_shift_reports(user_id,day,source,counts_json,created_at,updated_at) VALUES('u','2026-1-1','sign_out','{}','t','t')").run());
  const columns = f.ops.prepare("SELECT name FROM pragma_table_info('ops_owner_alert_sends')").all().map(row => row.name);
  for (const forbidden of ['body', 'text', 'phone', 'contact_number', 'to_number', 'message']) assert.ok(!columns.includes(forbidden), forbidden);
});

test('the health check lists every table each schema file creates', () => {
  const dir = new URL('../', import.meta.url);
  const files = readdirSync(dir).filter(name => name.endsWith('-schema.sql') || name === 'schema.sql');
  assert.deepEqual(HEALTH_SCHEMAS.map(([file]) => file).sort(), files.sort());
  for (const [file, , , tables] of HEALTH_SCHEMAS) {
    const created = [...readFileSync(new URL(file, dir), 'utf8').matchAll(/CREATE TABLE (?:IF NOT EXISTS )?"?([a-z_0-9]+)/gi)].map(match => match[1]);
    assert.deepEqual([...tables].sort(), created.sort(), file);
  }
});

test('sending is off unless all four secrets exist, the numbers are valid and Owner alerts is on', () => {
  const on = { alertsEnabled: true, away: true };
  assert.equal(sendingReadiness(SECRETS, on).ready, true);
  for (const name of OWNER_SECRETS) {
    for (const value of [undefined, '', '   ', 42]) {
      const env = { ...SECRETS, [name]: value };
      const state = sendingReadiness(env, on);
      assert.equal(state.ready, false, name); assert.equal(state.reason, 'secrets_missing'); assert.deepEqual(state.missing, [name]);
      assert.equal(secretStatus(env)[name], 'missing');
    }
  }
  assert.equal(sendingReadiness({}, on).missing.length, 4);
  assert.equal(sendingReadiness({ ...SECRETS, OWNER_PHONE: '9800012345' }, on).reason, 'phone_format');
  assert.equal(sendingReadiness({ ...SECRETS, JUSTCALL_FROM_NUMBER: 'sales line' }, on).reason, 'phone_format');
  assert.equal(sendingReadiness({ ...SECRETS, OWNER_PHONE: '+91 98000-12345' }, on).ready, true, 'spaces and dashes are allowed');
  assert.equal(sendingReadiness(SECRETS, { alertsEnabled: false, away: true }).reason, 'alerts_off');
  assert.equal(sendingReadiness(SECRETS, null).reason, 'alerts_off');
  for (const state of [sendingReadiness({}, on), sendingReadiness({ ...SECRETS, OWNER_PHONE: 'bad' }, on), sendingReadiness(SECRETS, on)]) assertNoSecrets(state, 'readiness');
  assert.deepEqual(secretStatus(SECRETS), Object.fromEntries(OWNER_SECRETS.map(name => [name, 'configured'])));
  assert.equal(CALL_SUPPORT.available, false);
});

test('the JustCall request uses the documented SMS endpoint, key:secret authorization and body fields', async () => {
  const { fetcher, calls } = fakeFetch();
  const result = await sendJustCallSms({ ...SECRETS, OWNER_PHONE: '+91 98000 12345' }, 'Hello owner', { fetcher });
  assert.deepEqual(result, { status: 'sent', httpStatus: 200, reason: '' });
  assert.equal(calls.length, 1);
  const [{ url, init }] = calls;
  assert.equal(url, 'https://api.justcall.io/v2.1/texts/new'); assert.equal(url, JUSTCALL_SMS_URL);
  assert.equal(init.method, 'POST'); assert.equal(init.redirect, 'error'); assert.ok(init.signal);
  assert.equal(init.headers.Authorization, `${SECRETS.JUSTCALL_API_KEY}:${SECRETS.JUSTCALL_API_SECRET}`);
  assert.equal(init.headers['Content-Type'], 'application/json'); assert.equal(init.headers.Accept, 'application/json');
  assert.deepEqual(JSON.parse(init.body), { justcall_number: '+15550001111', contact_number: '+919800012345', body: 'Hello owner' });
  // Failures return a status only: no response body, numbers or credentials.
  for (const [options, reason] of [[{ status: 401, body: '{"message":"bad key jc-key-SECRET-1234567"}' }, 'http_401'], [{ status: 200, body: '{"status":"error","message":"x"}' }, 'provider_error'], [{ fail: new TypeError('connect failed') }, 'network'], [{ fail: Object.assign(new Error('t'), { name: 'TimeoutError' }) }, 'timeout']]) {
    const failing = fakeFetch(options), outcome = await sendJustCallSms(SECRETS, 'x', { fetcher: failing.fetcher });
    assert.equal(outcome.status, 'failed'); assert.equal(outcome.reason, reason); assertNoSecrets(outcome, 'failure');
  }
  const none = fakeFetch();
  assert.equal((await sendJustCallSms({ ...SECRETS, JUSTCALL_API_SECRET: '' }, 'x', { fetcher: none.fetcher })).reason, 'not_configured');
  assert.equal(none.calls.length, 0, 'no request is made without every secret');
});

test('owner settings are admin only, revision locked, audited and need a live session', async t => {
  const f = fixture(t);
  for (const user of [SALES_MGR, AGENT, SHIP_MGR]) await assert.rejects(saveOwnerSettings(f.env, user, { expectedRevision: 0, away: true }, { verifySession: live(user) }), e => e.status === 403 && e.code === 'OWNER_FORBIDDEN');
  await assert.rejects(saveOwnerSettings(f.env, ADMIN, { expectedRevision: 0, away: true }), e => e.status === 401);
  await assert.rejects(saveOwnerSettings(f.env, ADMIN, { expectedRevision: 0, away: true }, { verifySession: live({ ...ADMIN, role: 'manager' }) }), e => e.status === 403);
  await assert.rejects(saveOwnerSettings(f.env, ADMIN, { expectedRevision: 0, away: 'yes' }, { verifySession: live(ADMIN) }), e => e.status === 400);
  await assert.rejects(saveOwnerSettings(f.env, ADMIN, { expectedRevision: 0, phone: '+1' }, { verifySession: live(ADMIN) }), e => e.status === 400);
  const saved = await saveOwnerSettings(f.env, ADMIN, { expectedRevision: 0, away: true }, { verifySession: live(ADMIN), now: T0 });
  assert.equal(saved.settings.away, true); assert.equal(saved.settings.awaySince, at(0)); assert.equal(saved.settings.revision, 1); assert.equal(saved.settings.alertsEnabled, false);
  assert.equal(saved.sending.reason, 'alerts_off');
  await assert.rejects(saveOwnerSettings(f.env, ADMIN, { expectedRevision: 0, alertsEnabled: true }, { verifySession: live(ADMIN) }), e => e.status === 409 && e.code === 'OWNER_REVISION_CONFLICT');
  const on = await saveOwnerSettings(f.env, ADMIN, { expectedRevision: 1, alertsEnabled: true }, { verifySession: live(ADMIN), now: T0 + 60000 });
  assert.equal(on.settings.awaySince, at(0), 'turning alerts on keeps the away start'); assert.equal(on.sending.ready, true);
  const back = await saveOwnerSettings(f.env, ADMIN, { expectedRevision: 2, away: false }, { verifySession: live(ADMIN), now: T0 + 120000 });
  assert.equal(back.settings.away, false); assert.equal(back.settings.awaySince, null);
  assert.deepEqual(f.ops.prepare("SELECT action FROM events WHERE module='owner' ORDER BY created_at").all().map(row => row.action), ['owner_marked_away', 'owner_alerts_changed', 'owner_marked_available']);
  assertNoSecrets(back, 'settings response');
  assert.deepEqual(await ownerAlertsMeta(f.env, AGENT), { canManage: false, canViewShiftReports: false });
  const meta = await ownerAlertsMeta(f.env, ADMIN); assert.equal(meta.canManage, true); assert.equal(meta.away, false); assert.equal(meta.revision, 3);
});

test('the owner report has counts and staff first names only, never customer details', async t => {
  const f = fixture(t); seedTeams(f); seedActivity(f);
  precheck(f, { record: 'L-100', minutes: 20 }); precheck(f, { record: 'L-100', minutes: 21 }, ); precheck(f, { record: 'L-101', outcome: 'block', codes: ['card_number_in_notes'], minutes: 22 }); precheck(f, { record: 'L-102', minutes: 23, codes: ['not_a_coaching_code'] });
  f.ops.prepare("INSERT INTO ops_manual_records(id,module,request_id,actor_id,actor_name,actor_role,payload_hash,record_json,receipt_json,created_at,updated_at) VALUES('m-1','leads','rq-m','a','A','sales',?,?,'{}',?,?)").run('a'.repeat(64), JSON.stringify({ name: PII[0], email: PII[1] }), at(30), at(30));
  const created = await checkEscalations(f.env, { now: T0 + 25 * 60000 });
  assert.equal(created.length, 1);
  const report = await buildOwnerReport(f.env, { since: at(0), until: at(120), now: T0 + 120 * 60000 });
  assert.equal(report.newLeads, 3); assert.equal(report.newOrders, 1); assert.equal(report.stageMoves, 1);
  assert.equal(report.warnings, 2, 'the same record and stage is counted once'); assert.equal(report.blocks, 1); assert.equal(report.coaching, 2);
  assert.deepEqual(report.logistics, { exceptions: 1, newExceptions: 1, openClaims: 1, claimUpdates: 1 });
  assert.deepEqual(report.escalations.map(item => [item.agent, item.team, item.count]), [['Ravi', 'sales', 3]]);
  assert.deepEqual(report.staff, { online: 1, offline: 4, total: 5 });
  assert.deepEqual(report.unavailable, []); assert.equal(report.quiet, false);
  const text = ownerReportText(report);
  assert.match(text, /^AUAPW CRM 11:30-13:30 IST/); assert.match(text, /URGENT 1 escalation: Ravi \(Sales\) 3 warnings\/24h/); assert.match(text, /New leads 3, orders 1/);
  assert.match(text, /Logistics exceptions 1 \(1 new\), open claims 1/); assert.match(text, /Staff online 1, offline 4/);
  assert.ok(text.length <= LIMITS.smsMaxChars);
  const everything = JSON.stringify(report) + text + escalationText(created[0]);
  for (const value of PII) assert.ok(!everything.includes(value), 'no customer data: ' + value);
  assert.ok(!everything.includes('Fixture'), 'staff are named by first name only');
  assertNoSecrets(everything, 'report');
  // The report never selects a customer column from the source database.
  for (const { name, query } of f.queries.filter(q => q.name === 'READ' && /\b(?:parts_requests|orders)\b/.test(q.query))) assert.doesNotMatch(query, /\b(?:name|email|phone|vin|address|customer_name|tracking_number|shipping_address)\b\s*(?:,|FROM)/i, name + ': ' + query);
  assert.equal(staffLabel('  <b>Eve</b> Example'), 'bEveb'); assert.equal(staffLabel(''), 'Agent');
});

test('the report degrades to unknown values and the views explain missing storage instead of failing', async t => {
  const f = fixture(t, { schemas: ['schema.sql'] });
  const report = await buildOwnerReport(f.env, { since: at(0), until: at(60), now: T0 + 3600000 });
  assert.equal(report.stageMoves, 0); assert.equal(report.warnings, null); assert.equal(report.logistics, null); assert.equal(report.escalations, null); assert.equal(report.staff.online, null);
  assert.ok(report.unavailable.includes('prechecks') && report.unavailable.includes('logistics'));
  assert.match(ownerReportText(report), /warned n\/a/);
  const status = await getOwnerStatus(f.env, ADMIN); assert.equal(status.storageReady, false); assert.match(status.notice, /owner-alerts-schema\.sql/);
  assert.deepEqual(await checkEscalations(f.env, { now: T0 }), []);
  await goAway(f);
  assert.equal((await deliverOwnerAlerts(f.env, { now: T0 + 3 * 3600000, fetcher: fakeFetch().fetcher })).state, 'storage_unavailable');
  const health = await getSystemHealth(f.env, ADMIN);
  assert.equal(health.schemas.find(s => s.file === 'schema.sql').status, 'applied');
  assert.equal(health.schemas.find(s => s.file === 'owner-alerts-schema.sql').status, 'not applied');
  const shifts = await getShiftReports(f.env, ADMIN, { now: T0 }); assert.equal(shifts.storageReady, false); assert.match(shifts.notice, /owner-alerts-schema\.sql/);
  const noOps = await readOwnerSettings({}); assert.equal(noOps.storageReady, false); assert.equal(noOps.away, false);
});

test('an escalation is created at exactly 3 distinct warnings or blocks in 24 hours, once per window', async t => {
  const f = fixture(t); seedTeams(f);
  precheck(f, { record: 'L-1', minutes: 0 });
  precheck(f, { record: 'L-1', minutes: 1 }); // same record and stage again: still one
  precheck(f, { record: 'L-2', outcome: 'block', minutes: 2 });
  precheck(f, { actor: OTHER.id, record: 'L-9', minutes: 2 });
  assert.deepEqual(await checkEscalations(f.env, { now: T0 + 5 * 60000 }), [], 'two distinct warnings do not escalate');
  precheck(f, { record: 'L-1', stage: 'won', outcome: 'block', minutes: 6 }); // third distinct
  const created = await checkEscalations(f.env, { now: T0 + 7 * 60000 });
  assert.equal(created.length, 1); assert.equal(created[0].agent_id, AGENT.id); assert.equal(created[0].team, 'sales'); assert.equal(created[0].event_count, 3);
  precheck(f, { record: 'L-3', minutes: 8 });
  assert.deepEqual(await checkEscalations(f.env, { now: T0 + 9 * 60000 }), [], 'a fourth warning in the same window does not escalate again');
  assert.equal(f.ops.prepare('SELECT count(*) n FROM ops_owner_escalations').get().n, 1);
  assert.equal(f.ops.prepare("SELECT count(*) n FROM events WHERE action='owner_escalation_created'").get().n, 1);
  // Warnings older than 24 hours do not count; a new window can escalate again.
  const later = T0 + 26 * 3600000;
  assert.deepEqual(await checkEscalations(f.env, { now: later }), []);
  for (const [i, record] of ['L-20', 'L-21', 'L-22'].entries()) precheck(f, { record, minutes: 26 * 60 - 10 + i });
  assert.equal((await checkEscalations(f.env, { now: later })).length, 1);
  // Passes never count.
  const g = fixture(t);
  for (const record of ['A', 'B', 'C', 'D']) precheck(g, { record, outcome: 'pass' });
  assert.deepEqual(await checkEscalations(g.env, { now: T0 + 60000 }), []);
});

test('escalation alerts reach the agent\'s team manager and administrators, not other teams', async t => {
  const f = fixture(t); seedTeams(f);
  // getAlerts reads with the real clock, so place the warnings and the escalation just after the cursor.
  const recent = Math.floor((Date.now() - T0) / 60000) - 5;
  for (const record of ['L-1', 'L-2', 'L-3']) precheck(f, { record, minutes: recent });
  const cursorTime = new Date(Date.now() - 60000).toISOString();
  await checkEscalations(f.env, { now: Date.now() });
  const alertsFor = async user => (await getAlerts(f.env, user, cursorTime)).alerts.filter(item => item.kind === 'escalation');
  const forManager = await alertsFor(SALES_MGR);
  assert.equal(forManager.length, 1); assert.match(forManager[0].title, /^Escalation: Ravi \(Sales\) had 3 stage warnings or blocks in 24 hours$/);
  assert.equal((await alertsFor(ADMIN)).length, 1);
  assert.equal((await alertsFor(SHIP_MGR)).length, 0, 'another team\'s manager is not alerted');
  assert.equal((await alertsFor(AGENT)).length, 0, 'the agent is not a manager');
});

test('rate limits: one report per 30 minutes, 12 texts a day, 6 escalations a day', () => {
  const now = T0;
  const row = (kind, status, minutesAgo) => ({ kind, status, created_at: new Date(now - minutesAgo * 60000).toISOString() });
  assert.deepEqual(rateDecision([], 'report', now), { allowed: true, reason: '' });
  assert.equal(rateDecision([row('report', 'sent', 29)], 'report', now).reason, 'min_gap');
  assert.equal(rateDecision([row('test', 'failed', 10)], 'test', now).reason, 'min_gap', 'failed attempts also wait');
  assert.equal(rateDecision([row('report', 'sent', 31)], 'report', now).allowed, true);
  assert.equal(rateDecision([row('report', 'skipped', 1)], 'report', now).allowed, true, 'skipped attempts are not sends');
  assert.equal(rateDecision([row('escalation', 'sent', 1)], 'report', now).allowed, true, 'an escalation does not delay the report');
  assert.equal(rateDecision([row('report', 'sent', 1)], 'escalation', now).allowed, true, 'escalations skip the 30-minute gap');
  const day = Array.from({ length: 12 }, (_, i) => row('report', 'sent', 60 + i * 60));
  assert.equal(rateDecision(day, 'escalation', now).reason, 'daily_limit');
  assert.equal(rateDecision(day.slice(1), 'report', now).allowed, true);
  assert.equal(rateDecision([...day.slice(1), row('report', 'sent', 25 * 60)], 'report', now).allowed, true, 'only the last 24 hours count');
  assert.equal(rateDecision(Array.from({ length: 6 }, (_, i) => row('escalation', 'sent', i + 1)), 'escalation', now).reason, 'escalation_daily_limit');
});

test('nothing is sent without all secrets, the Owner alerts switch and the away state', async t => {
  for (const [label, secrets, alertsEnabled, away, state] of [
    ['missing secret', { ...SECRETS, OWNER_PHONE: undefined }, true, true, 'secrets_missing'],
    ['no secrets', {}, true, true, 'secrets_missing'],
    ['switch off', SECRETS, false, true, 'alerts_off'],
    ['available', SECRETS, true, false, 'not_away']]) {
    const f = fixture(t, { secrets }); seedActivity(f); for (const record of ['L-1', 'L-2', 'L-3']) precheck(f, { record, minutes: 10 });
    await checkEscalations(f.env, { now: T0 + 11 * 60000 });
    if (away) await goAway(f, { alertsEnabled });
    else { const s = await readOwnerSettings(f.env); await saveOwnerSettings(f.env, ADMIN, { expectedRevision: s.revision, alertsEnabled }, { verifySession: live(ADMIN), now: T0 }); }
    const { fetcher, calls } = fakeFetch();
    const result = await deliverOwnerAlerts(f.env, { now: T0 + 3 * 3600000, fetcher });
    assert.equal(result.state, state, label); assert.equal(calls.length, 0, label);
    assert.equal(f.ops.prepare('SELECT count(*) n FROM ops_owner_alert_sends').get().n, 0, label);
    if (state !== 'not_away') await assert.rejects(sendOwnerReportNow(f.env, ADMIN, {}, { verifySession: live(ADMIN), now: T0 + 3 * 3600000, fetcher }), e => e.status === 409 && e.code === 'OWNER_SENDING_OFF');
    assert.equal(calls.length, 0, label);
  }
});

test('while away: escalations are sent at once, the report every 2 hours, quiet periods send nothing', async t => {
  const f = fixture(t); seedTeams(f);
  const logs = captureLogs(t);
  await goAway(f, { minutes: 0 });
  const { fetcher, calls } = fakeFetch();
  // Quiet: nothing happened, nothing is sent even after 2 hours.
  assert.equal((await deliverOwnerAlerts(f.env, { now: T0 + 121 * 60000, fetcher })).state, 'quiet'); assert.equal(calls.length, 0);
  seedActivity(f);
  // Not due yet at 60 minutes.
  const early = await deliverOwnerAlerts(f.env, { now: T0 + 60 * 60000, fetcher }); assert.equal(early.sent, 0); assert.ok(early.next); assert.equal(calls.length, 0);
  // An escalation goes out immediately through the pipeline hook.
  for (const [i, record] of ['L-1', 'L-2', 'L-3'].entries()) precheck(f, { record, minutes: 61 + i });
  assert.equal(await onPrecheckRecorded(f.env, AGENT, { now: T0 + 64 * 60000, fetcher }), 1);
  assert.equal(calls.length, 1);
  assert.match(JSON.parse(calls[0].init.body).body, /^AUAPW CRM URGENT: Ravi \(Sales\) had 3 pipeline warnings or blocks in 24h/);
  assert.equal(f.ops.prepare('SELECT owner_notified n FROM ops_owner_escalations').get().n, 1);
  assert.equal(await onPrecheckRecorded(f.env, AGENT, { now: T0 + 65 * 60000, fetcher }), 0, 'no second escalation');
  assert.equal(calls.length, 1);
  // The scheduled report is due 2 hours after going away and includes the escalation.
  const due = await deliverOwnerAlerts(f.env, { now: T0 + 121 * 60000, fetcher });
  assert.equal(due.sent, 1); assert.equal(calls.length, 2);
  const report = JSON.parse(calls[1].init.body).body;
  assert.match(report, /URGENT 1 escalation/); assert.match(report, /New leads 2, orders 1/);
  for (const value of PII) assert.ok(!report.includes(value));
  // Not again until another 2 hours have passed.
  assert.equal((await deliverOwnerAlerts(f.env, { now: T0 + 150 * 60000, fetcher })).sent, 0); assert.equal(calls.length, 2);
  const sends = f.ops.prepare('SELECT * FROM ops_owner_alert_sends ORDER BY created_at').all();
  assert.deepEqual(sends.map(row => [row.kind, row.status, row.http_status]), [['escalation', 'sent', 200], ['report', 'sent', 200]]);
  assert.equal(sends[1].report_from, at(0)); assert.equal(sends[1].report_to, at(121));
  assertNoSecrets(sends, 'send records'); assertNoSecrets(logs.join('\n'), 'logs');
  for (const value of PII) assert.ok(!JSON.stringify(sends).includes(value));
});

test('failed sends are recorded with a status only and count toward the limits', async t => {
  const f = fixture(t); const logs = captureLogs(t);
  seedActivity(f); await goAway(f);
  const failing = fakeFetch({ status: 401, body: '{"message":"Invalid jc-key-SECRET-1234567"}' });
  const first = await deliverOwnerAlerts(f.env, { now: T0 + 121 * 60000, fetcher: failing.fetcher });
  assert.equal(first.failed, 1);
  const row = f.ops.prepare('SELECT kind,status,http_status,reason FROM ops_owner_alert_sends').get();
  assert.deepEqual({ ...row }, { kind: 'report', status: 'failed', http_status: 401, reason: 'http_401' });
  // A failed report is retried, but not within 30 minutes.
  assert.equal((await deliverOwnerAlerts(f.env, { now: T0 + 140 * 60000, fetcher: failing.fetcher })).state, 'min_gap');
  assert.equal(failing.calls.length, 1);
  const status = await getOwnerStatus(f.env, ADMIN, { now: T0 + 140 * 60000 });
  assert.equal(status.usage.last24h, 1); assert.equal(status.sends[0].reason, 'http_401');
  assertNoSecrets(status, 'status'); assertNoSecrets(logs.join('\n'), 'logs');
});

test('Send report now is admin only, needs a live session and obeys the 30-minute and daily limits', async t => {
  const f = fixture(t); seedActivity(f); await goAway(f);
  const { fetcher, calls } = fakeFetch();
  await assert.rejects(sendOwnerReportNow(f.env, SALES_MGR, {}, { verifySession: live(SALES_MGR), fetcher }), e => e.status === 403);
  await assert.rejects(sendOwnerReportNow(f.env, ADMIN, {}, { fetcher }), e => e.status === 401);
  await assert.rejects(sendOwnerReportNow(f.env, ADMIN, { phone: '+1555' }, { verifySession: live(ADMIN), fetcher }), e => e.status === 400);
  const sent = await sendOwnerReportNow(f.env, ADMIN, {}, { verifySession: live(ADMIN), now: T0 + 90 * 60000, fetcher });
  assert.deepEqual(sent, { ok: true, status: 'sent', reason: '', httpStatus: 200 });
  await assert.rejects(sendOwnerReportNow(f.env, ADMIN, {}, { verifySession: live(ADMIN), now: T0 + 100 * 60000, fetcher }), e => e.status === 429 && e.code === 'OWNER_RATE_LIMITED');
  assert.equal(calls.length, 1);
  for (let i = 1; i < LIMITS.maxPerDay; i++) f.ops.prepare("INSERT INTO ops_owner_alert_sends(id,kind,status,created_at) VALUES(?, 'report','sent',?)").run('old-' + i, at(90 - i * 40));
  await assert.rejects(sendOwnerReportNow(f.env, ADMIN, {}, { verifySession: live(ADMIN), now: T0 + 200 * 60000, fetcher }), e => e.status === 429 && /daily limit/.test(e.message));
  assert.equal(calls.length, 1);
  assert.equal(f.ops.prepare("SELECT actor_id FROM ops_owner_alert_sends WHERE kind='test'").get().actor_id, ADMIN.id);
});

test('an urgent escalation over the daily limit is recorded as skipped and not retried', async t => {
  const f = fixture(t); seedTeams(f); await goAway(f);
  for (let i = 0; i < LIMITS.maxEscalationsPerDay; i++) f.ops.prepare("INSERT INTO ops_owner_alert_sends(id,kind,status,created_at) VALUES(?,'escalation','sent',?)").run('e-' + i, at(i));
  for (const record of ['L-1', 'L-2', 'L-3']) precheck(f, { record, minutes: 30 });
  const { fetcher, calls } = fakeFetch();
  assert.equal(await onPrecheckRecorded(f.env, AGENT, { now: T0 + 31 * 60000, fetcher }), 1);
  assert.equal(calls.length, 0);
  assert.deepEqual({ ...f.ops.prepare("SELECT status,reason FROM ops_owner_alert_sends WHERE escalation_id<>''").get() }, { status: 'skipped', reason: 'escalation_daily_limit' });
  await deliverOwnerAlerts(f.env, { now: T0 + 50 * 60000, fetcher, escalationsOnly: true });
  assert.equal(f.ops.prepare("SELECT count(*) n FROM ops_owner_alert_sends WHERE escalation_id<>''").get().n, 1, 'not retried');
});

test('the scheduled run records its time, closes the previous business day once and delivers', async t => {
  const f = fixture(t); seedTeams(f); seedActivity(f); await goAway(f);
  f.ops.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) VALUES('y-1',?,?, 'sales','record_opened','leads','L-1','opened','',?)").run(AGENT.id, AGENT.name, '2026-12-09T08:00:00.000Z');
  const { fetcher, calls } = fakeFetch();
  const now = T0 + 121 * 60000;
  const result = await runOwnerAlertCron(f.env, { now, fetcher });
  assert.deepEqual(result.errors, []); assert.equal(result.day.day, '2026-12-09'); assert.equal(result.day.reports, 1); assert.equal(result.delivery.sent, 1); assert.equal(calls.length, 1);
  const state = JSON.parse(f.ops.prepare("SELECT value FROM settings WHERE key='ownerAlertsCron'").get().value);
  assert.equal(state.lastRunAt, new Date(now).toISOString()); assert.equal(state.lastClosedDay, '2026-12-09');
  const again = await runOwnerAlertCron(f.env, { now: now + 15 * 60000, fetcher });
  assert.equal(again.day.alreadyClosed, true); assert.equal(calls.length, 1);
  const health = await getSystemHealth(f.env, ADMIN, { now: now + 16 * 60000 });
  assert.equal(health.cron.ownerAlertsLastRunAt, new Date(now + 15 * 60000).toISOString());
  // A broken step does not stop the run.
  const broken = fixture(t, { schemas: ['schema.sql'] });
  const partial = await runOwnerAlertCron(broken.env, { now, fetcher });
  assert.ok(partial.delivery); assert.ok(JSON.parse(broken.ops.prepare("SELECT value FROM settings WHERE key='ownerAlertsCron'").get().value).lastRunAt);
});

test('shift reports: counts at sign-out, end-of-day completion, manager and admin scope', async t => {
  const f = fixture(t); seedTeams(f);
  const now = Date.parse('2026-12-10T12:00:00.000Z'), day = businessDay(now);
  assert.equal(day, '2026-12-10');
  const ev = (id, user, action, iso) => f.ops.prepare('INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id, user.id, user.name, user.role, action, 'leads', 'L-1', 'x', 'Customer ' + PII[0], iso);
  ev('a1', AGENT, 'record_opened', '2026-12-10T04:00:00.000Z'); ev('a2', AGENT, 'record_opened', '2026-12-10T05:00:00.000Z'); ev('a3', AGENT, 'pipeline_stage_changed', '2026-12-10T06:00:00.000Z');
  ev('a4', AGENT, 'note_added', '2026-12-10T07:00:00.000Z'); ev('a5', AGENT, 'crm_followup_created', '2026-12-10T08:00:00.000Z');
  ev('o1', OTHER, 'logistics_shipment_updated', '2026-12-10T06:30:00.000Z');
  ev('old', AGENT, 'record_opened', '2026-12-09T10:00:00.000Z');
  precheck(f, { record: 'L-1', minutes: (Date.parse('2026-12-10T06:10:00.000Z') - T0) / 60000 });
  const saved = await recordShiftReport(f.env, AGENT, { now });
  assert.equal(saved.day, day);
  assert.deepEqual(saved.counts, { actions: 5, recordsOpened: 2, stageMoves: 1, statusUpdates: 0, notes: 1, followups: 1, handoffSteps: 0, logistics: 0, warnings: 1, blocks: 0 });
  assert.equal(f.ops.prepare('SELECT source FROM ops_shift_reports WHERE user_id=?').get(AGENT.id).source, 'sign_out');
  assert.ok(!JSON.stringify(f.ops.prepare('SELECT * FROM ops_shift_reports').all()).includes(PII[0]), 'counts only');
  await assert.rejects(getShiftReports(f.env, AGENT, { now }), e => e.status === 403);
  const manager = await getShiftReports(f.env, SALES_MGR, { now });
  assert.equal(manager.scope, 'managed'); assert.deepEqual(manager.agents.map(a => a.userId), [AGENT.id], 'a manager sees their own team only');
  assert.equal(manager.agents[0].source, 'sign_out'); assert.equal(manager.totals.recordsOpened, 2);
  const shipping = await getShiftReports(f.env, SHIP_MGR, { now });
  assert.deepEqual(shipping.agents.map(a => [a.userId, a.source, a.counts.logistics]), [[OTHER.id, 'live', 1]]);
  const all = await getShiftReports(f.env, ADMIN, { now });
  assert.deepEqual(all.agents.map(a => a.userId).sort(), [AGENT.id, OTHER.id].sort());
  await assert.rejects(getShiftReports(f.env, ADMIN, { now, day: '2026-12-11' }), e => e.status === 400);
  await assert.rejects(getShiftReports(f.env, ADMIN, { now, day: 'yesterday' }), e => e.status === 400);
  // End of day for 2026-12-10 runs on the next business day and keeps the day's full counts.
  ev('a6', AGENT, 'record_opened', '2026-12-10T15:00:00.000Z');
  const closed = await closeBusinessDay(f.env, { now: Date.parse('2026-12-11T00:30:00.000Z') });
  assert.equal(closed.day, '2026-12-10'); assert.equal(closed.reports, 2);
  const row = f.ops.prepare('SELECT source,counts_json FROM ops_shift_reports WHERE user_id=? AND day=?').get(AGENT.id, '2026-12-10');
  assert.equal(row.source, 'end_of_day'); assert.equal(JSON.parse(row.counts_json).recordsOpened, 3);
  const past = await getShiftReports(f.env, ADMIN, { now: Date.parse('2026-12-11T01:00:00.000Z'), day: '2026-12-10' });
  assert.equal(past.agents.length, 2); assert.ok(past.agents.every(a => a.source === 'end_of_day'));
});

test('status, preview and health are admin only and show names and states, never values', async t => {
  const f = fixture(t, { secrets: { ...SECRETS, OPENAI_API_KEY: 'sk-SECRET-openai-000000', OPENAI_CHAT_MODEL: 'gpt-fixture' } });
  f.env.AI = { run() {} }; f.env.AI_QUEUE = { send() {} };
  for (const user of [SALES_MGR, AGENT, SHIP_MGR]) {
    await assert.rejects(getOwnerStatus(f.env, user), e => e.status === 403);
    await assert.rejects(getOwnerReportPreview(f.env, user), e => e.status === 403);
    await assert.rejects(getSystemHealth(f.env, user), e => e.status === 403);
  }
  const status = await getOwnerStatus(f.env, ADMIN);
  assert.deepEqual(status.secrets, OWNER_SECRETS.map(name => ({ name, status: 'configured' })));
  assert.equal(status.call.available, false); assert.equal(status.storageReady, true);
  const preview = await getOwnerReportPreview(f.env, ADMIN); assert.equal(preview.basis, 'last_2_hours'); assert.match(preview.text, /^AUAPW CRM/);
  const health = await getSystemHealth(f.env, ADMIN);
  assert.deepEqual(health.bindings.map(b => [b.name, b.status]), [['OPS', 'present'], ['READ', 'present'], ['IDENTITY', 'present'], ['AI', 'present'], ['AI_QUEUE', 'present'], ['STAGING', 'missing']]);
  assert.equal(health.secrets[0].items.every(item => item.status === 'configured'), true);
  assert.equal(health.secrets.find(g => /AI providers/.test(g.group)).items.find(i => i.name === 'OPENAI_API_KEY').status, 'configured');
  assert.equal(health.aiProviders.find(p => p.id === 'openai').status, 'configured'); assert.equal(health.aiProviders.find(p => p.id === 'anthropic').status, 'missing');
  assert.equal(health.schemas.find(s => s.file === 'owner-alerts-schema.sql').status, 'applied');
  assert.equal(health.schemas.find(s => s.file === 'chat-schema.sql').status, 'not applied');
  assert.equal(health.schemas.find(s => s.file === 'users-schema.sql').status, 'not applied');
  assert.equal(health.ownerAlerts.sending, 'off'); assert.equal(health.ownerAlerts.call, 'not available');
  for (const value of [status, preview, health]) { assertNoSecrets(value, 'view'); assert.ok(!JSON.stringify(value).includes('sk-SECRET-openai')); }
});
