import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import {
  VOICE_PATH, DAILY_LIMITS, buildDailyReport, dailySmsText, dailyFullText, runOwnerDailyCron, ownerVoiceBriefing, readDailySettings,
  saveDailySettings, getDailyOverview, getDailyReport, sendDailyNow, handleOwnerDailyApi, reportDay, istHour, deliveryStatus, spokenBriefing,
} from '../src/owner-daily.js';
import { RELEASE_NOTES } from '../src/release-notes.js';
import { HEALTH_SCHEMAS } from '../src/owner-alerts.js';

// Synthetic fixtures only. The customer values below are planted so the tests can prove they never
// reach a report, a text, an email, a phone report or a stored row.
const ADMIN = { id: 'od-admin', name: 'Fixture Owner', role: 'admin', is_active: 1 };
const AGENT = { id: 'od-agent', name: 'Ravi Fixture', role: 'sales', is_active: 1 };
const MANAGER = { id: 'od-mgr', name: 'Meena Fixture', role: 'manager', is_active: 1 };
const PII = ['Priya Customer', 'priya.customer@example.invalid', '+1 555 867 5309', '1HGCM82633A004352', '42 Example Lane', 'TRACK-PII-998877'];
const OWNER = '+919800012345';
const TOKEN = 'voice-token-SECRET-0123456789abcdefghijklmnop';
const SECRETS = { JUSTCALL_API_KEY: 'jc-key-SECRET-1234567', JUSTCALL_API_SECRET: 'jc-secret-SECRET-7654321', JUSTCALL_FROM_NUMBER: '+15550001111', OWNER_PHONE: OWNER, OWNER_VOICE_TOKEN: TOKEN };
const DAY = '2026-12-10';
const IN_DAY = '2026-12-10T08:00:00.000Z'; // 1:30 PM India time on Dec 10
const MORNING = Date.parse('2026-12-11T03:45:00.000Z'); // 9:15 AM India time on Dec 11
const live = user => async () => user;
const SCHEMAS = ['schema.sql', 'ai-schema.sql', 'manual-records-schema.sql', 'routing-schema.sql', 'oversight-schema.sql', 'pipeline-schema.sql', 'logistics-schema.sql', 'owner-alerts-schema.sql', 'finance-schema.sql', 'order-desk-schema.sql', 'team-chat-schema.sql', 'owner-daily-schema.sql'];

function fixture(t, { secrets = SECRETS, schemas = SCHEMAS } = {}) {
  const source = new DatabaseSync(':memory:'), ops = new DatabaseSync(':memory:');
  t.after(() => { source.close(); ops.close(); });
  source.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,name TEXT,email TEXT,phone TEXT,role TEXT,is_active INTEGER);
    CREATE TABLE parts_requests(id TEXT PRIMARY KEY,name TEXT,email TEXT,phone TEXT,vin TEXT,address TEXT,created_at TEXT);
    CREATE TABLE orders(id TEXT PRIMARY KEY,order_number TEXT,customer_name TEXT,email TEXT,phone TEXT,tracking_number TEXT,shipping_address TEXT,created_at TEXT);`);
  for (const p of [ADMIN, AGENT, MANAGER]) source.prepare('INSERT INTO users VALUES(?,?,?,?,?,?)').run(p.id, p.name, p.id + '@staff.invalid', '+10000000000', p.role, p.is_active);
  for (const file of schemas) ops.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  const bind = (db, name) => ({
    prepare(query) {
      const bound = values => ({
        bind: (...params) => bound(params),
        async first() { return db.prepare(query).get(...values) || null; },
        async all() { return { results: db.prepare(query).all(...values) }; },
        async run() { if (name === 'READ') throw new Error('Source writes are forbidden'); return { meta: { changes: db.prepare(query).run(...values).changes } }; },
        _exec() { return db.prepare(query).run(...values); },
      });
      return bound([]);
    },
    async batch(statements) { db.exec('BEGIN IMMEDIATE'); try { for (const s of statements) s._exec(); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; } return statements.map(() => ({ success: true })); },
  });
  const env = { OPS: bind(ops, 'OPS'), READ: bind(source, 'READ'), IDENTITY: bind(source, 'IDENTITY'), ...secrets };
  return { env, ops, source };
}
function seed(f, { finance = true } = {}) {
  f.source.prepare('INSERT INTO parts_requests VALUES(?,?,?,?,?,?,?)').run('L-1', PII[0], PII[1], PII[2], PII[3], PII[4], '2026-12-10 07:00:00');
  f.source.prepare('INSERT INTO parts_requests VALUES(?,?,?,?,?,?,?)').run('L-2', PII[0], PII[1], PII[2], PII[3], PII[4], '2026-12-10 09:00:00');
  f.source.prepare('INSERT INTO orders VALUES(?,?,?,?,?,?,?,?)').run('O-1', 'AUAPW-1', PII[0], PII[1], PII[2], PII[5], PII[4], '2026-12-10 08:00:00');
  f.ops.prepare('INSERT INTO ops_team_members(user_id,team,is_manager,updated_by,updated_at) VALUES(?,?,?,?,?)').run(AGENT.id, 'sales', 0, 'fixture', IN_DAY);
  f.ops.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,record_id,outcome,detail,created_at) VALUES('ev-1',?,?,?,'pipeline_stage_changed','leads','L-1','won',?,?)").run(AGENT.id, AGENT.name, 'sales', 'Stage won for ' + PII[0], IN_DAY);
  f.ops.prepare("INSERT INTO ops_shift_reports(user_id,day,user_name,user_role,source,counts_json,first_activity_at,last_activity_at,created_at,updated_at) VALUES(?,?,?,?,'end_of_day',?,?,?,?,?)").run(AGENT.id, DAY, AGENT.name, 'sales', JSON.stringify({ actions: 12, stageMoves: 4, handoffSteps: 1, warnings: 1, blocks: 0 }), IN_DAY, IN_DAY, IN_DAY, IN_DAY);
  if (finance) f.ops.prepare("INSERT INTO ops_invoices(id,request_id,number,customer_name,customer_email,customer_phone,items_json,subtotal_cents,total_cents,paid_cents,status,due_date,created_by,created_by_name,created_at,updated_at) VALUES('inv-1','rq-inv-1','INV-1',?,?,?,'[]',150000,150000,50000,'partial','2026-12-01','x','x',?,?)").run(PII[0], PII[1], PII[2], IN_DAY, IN_DAY);
  if (finance) f.ops.prepare("INSERT INTO ops_invoice_payments(id,request_id,invoice_id,method,amount_cents,reference,received_at,recorded_by,created_at) VALUES('pay-1','rq-pay-1','inv-1','zelle',50000,?,?,'x',?)").run('ref ' + PII[0], DAY, IN_DAY);
  f.ops.prepare("INSERT INTO ops_order_cases(id,order_id,kind,status,issue,revision,last_request_id,opened_by,updated_by,created_at,updated_at) VALUES('case-1','O-1','chargeback','open',?,1,'rq-case-1','x','x',?,?)").run('Dispute by ' + PII[0], IN_DAY, IN_DAY);
}
function fakeFetch() {
  const calls = [];
  const fetcher = async (url, init) => { calls.push({ url: String(url), init }); return new Response('{"status":"success","data":[]}', { status: 200, headers: { 'content-type': 'application/json' } }); };
  return { fetcher, calls };
}
function noPii(text) { for (const value of [...PII, OWNER, TOKEN, SECRETS.JUSTCALL_API_KEY]) assert.ok(!String(text).includes(value), 'leaked ' + value); }
function voiceRequest(query, token = TOKEN) { return new Request('https://crm.example.invalid' + VOICE_PATH + '?' + new URLSearchParams(query), { headers: token ? { authorization: 'Bearer ' + token } : {} }); }

test('report day and hour use India time', () => {
  assert.equal(reportDay(MORNING), DAY);
  assert.equal(istHour(MORNING), 9);
  assert.equal(reportDay(Date.parse('2026-12-10T19:00:00.000Z')), DAY); // 12:30 AM Dec 11 India time
});

test('the daily report covers money, sales, team and problems, with no customer details', async t => {
  const f = fixture(t); seed(f);
  const report = await buildDailyReport(f.env, { day: DAY, now: MORNING, fetcher: fakeFetch().fetcher, ai: false });
  assert.equal(report.activity.newLeads, 2);
  assert.equal(report.activity.newOrders, 1);
  assert.equal(report.money.invoices.paidCents, 50000);
  assert.equal(report.money.invoices.outstandingCents, 100000);
  assert.equal(report.money.invoices.overdueCount, 1);
  assert.equal(report.money.cases.open.chargeback, 1);
  assert.equal(report.team.won, 1);
  assert.equal(report.team.activePeople, 1);
  assert.equal(report.team.top[0].name, 'Ravi');
  assert.ok(report.problems.some(p => /chargeback/.test(p)));
  assert.ok(report.problems.some(p => /overdue/.test(p)));
  assert.equal(report.calls.connected, true);
  assert.equal(report.changes.length, RELEASE_NOTES.length);
  const sms = dailySmsText(report), full = dailyFullText(report);
  assert.ok(sms.length <= DAILY_LIMITS.smsChars);
  assert.match(sms, /invoices paid \$500/);
  assert.match(full, /WHAT CHANGED IN THE CRM/);
  noPii(JSON.stringify(report)); noPii(sms); noPii(full);
});

test('a missing table makes that part unknown, not zero', async t => {
  const f = fixture(t, { schemas: SCHEMAS.filter(file => file !== 'finance-schema.sql') }); seed(f, { finance: false });
  const report = await buildDailyReport(f.env, { day: DAY, now: MORNING, fetcher: fakeFetch().fetcher, ai: false });
  assert.equal(report.money.invoices, null);
  assert.match(dailySmsText(report), /invoices paid n\/a/);
});

test('the morning run builds and texts the report once, then marks CRM changes as reported', async t => {
  const f = fixture(t); seed(f); const { fetcher, calls } = fakeFetch();
  assert.equal((await runOwnerDailyCron(f.env, { now: Date.parse('2026-12-11T02:00:00.000Z'), fetcher })).state, 'not_due'); // 7:30 AM
  const first = await runOwnerDailyCron(f.env, { now: MORNING, fetcher });
  assert.equal(first.state, 'sent'); assert.equal(first.sms, 'sent'); assert.equal(first.email, 'skipped');
  const texts = calls.filter(c => c.url.endsWith('/texts/new'));
  assert.equal(texts.length, 1);
  const body = JSON.parse(texts[0].init.body); assert.equal(body.contact_number, OWNER); noPii(body.body);
  assert.equal((await runOwnerDailyCron(f.env, { now: MORNING + 15 * 60000, fetcher })).state, 'done');
  assert.equal(calls.filter(c => c.url.endsWith('/texts/new')).length, 1);
  const stored = f.ops.prepare('SELECT * FROM ops_owner_daily_reports WHERE day=?').get(DAY);
  assert.equal(stored.status, 'ready'); assert.equal(stored.sms_status, 'sent'); noPii(stored.report_json);
  const next = await buildDailyReport(f.env, { day: '2026-12-11', now: MORNING + 86400000, fetcher, ai: false });
  assert.equal(next.changes.length, 0, 'changes are reported once');
});

test('no text goes out when JustCall or the owner number is missing, and none late in the day', async t => {
  const f = fixture(t, { secrets: { OWNER_VOICE_TOKEN: TOKEN } }); seed(f); const { fetcher, calls } = fakeFetch();
  const result = await runOwnerDailyCron(f.env, { now: MORNING, fetcher });
  assert.equal(result.sms, 'skipped'); assert.equal(calls.length, 0);
  assert.equal(f.ops.prepare('SELECT sms_reason FROM ops_owner_daily_reports WHERE day=?').get(DAY).sms_reason, 'not_configured');
  const g = fixture(t); seed(g); const late = fakeFetch();
  const evening = await runOwnerDailyCron(g.env, { now: Date.parse('2026-12-11T13:00:00.000Z'), fetcher: late.fetcher }); // 6:30 PM
  assert.equal(evening.sms, 'skipped'); assert.equal(late.calls.filter(c => c.url.endsWith('/texts/new')).length, 0);
});

test('the owner can turn the report off and change the hour; other roles cannot', async t => {
  const f = fixture(t);
  assert.deepEqual((await readDailySettings(f.env)).hour, 9);
  await assert.rejects(saveDailySettings(f.env, MANAGER, { expectedRevision: 0, hour: 8 }, { verifySession: live(MANAGER) }), /administrators/);
  const saved = await saveDailySettings(f.env, ADMIN, { expectedRevision: 0, hour: 8, enabled: false }, { verifySession: live(ADMIN) });
  assert.equal(saved.settings.hour, 8); assert.equal(saved.settings.enabled, false);
  await assert.rejects(saveDailySettings(f.env, ADMIN, { expectedRevision: 0, hour: 7 }, { verifySession: live(ADMIN) }), /changed/);
  assert.equal((await runOwnerDailyCron(f.env, { now: MORNING })).state, 'off');
  await assert.rejects(getDailyOverview(f.env, AGENT), /administrators/);
});

test('send now rebuilds yesterday and is limited to 3 a day', async t => {
  const f = fixture(t); seed(f); const { fetcher } = fakeFetch();
  for (let i = 0; i < DAILY_LIMITS.manualSendsPerDay; i++) assert.equal((await sendDailyNow(f.env, ADMIN, {}, { verifySession: live(ADMIN), now: MORNING + i * 60000, fetcher })).sms, 'sent');
  await assert.rejects(sendDailyNow(f.env, ADMIN, {}, { verifySession: live(ADMIN), now: MORNING + 10 * 60000, fetcher }), /3 times a day/);
  const view = await getDailyReport(f.env, ADMIN, { day: DAY });
  assert.equal(view.report.day, DAY); noPii(view.text);
  const overview = await getDailyOverview(f.env, ADMIN, { now: MORNING });
  assert.equal(overview.reports.length, 1); noPii(JSON.stringify(overview));
});

test('the phone report answers only the owner, with the shared secret, and never leaks secrets', async t => {
  const f = fixture(t); seed(f); const { fetcher } = fakeFetch(), now = Date.parse(IN_DAY) + 2 * 3600000;
  const none = fixture(t, { secrets: {} });
  assert.equal((await ownerVoiceBriefing(voiceRequest({ phone: OWNER }), none.env, { now })).status, 503);
  assert.equal((await ownerVoiceBriefing(voiceRequest({ phone: OWNER }, 'wrong-token'), f.env, { now })).status, 401);
  const stranger = await (await ownerVoiceBriefing(voiceRequest({ phone: '+15557654321' }), f.env, { now, fetcher })).json();
  assert.equal(stranger.ok, false); assert.match(stranger.briefing, /only to the owner/);
  const response = await ownerVoiceBriefing(voiceRequest({ phone: '+91 98000 12345' }), f.env, { now, fetcher });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const answer = await response.json();
  assert.equal(answer.ok, true);
  assert.match(answer.briefing, /2 new leads and 1 new order/);
  assert.match(answer.briefing, /chargeback/);
  assert.ok(answer.briefing.length <= DAILY_LIMITS.spokenChars);
  noPii(JSON.stringify(answer));
  const log = f.ops.prepare('SELECT outcome,reason FROM ops_owner_voice_requests ORDER BY created_at').all().map(r => r.outcome + ':' + r.reason);
  assert.deepEqual(log.sort(), ['answered:', 'refused:caller', 'refused:token'].sort());
});

test('a PIN can be required, and repeated wrong tries pause the phone report', async t => {
  const f = fixture(t, { secrets: { ...SECRETS, OWNER_VOICE_PIN: '4321' } }); const { fetcher } = fakeFetch(), now = Date.parse(IN_DAY);
  assert.equal(deliveryStatus(f.env).voice.pinRequired, true);
  const ask = await (await ownerVoiceBriefing(voiceRequest({ phone: OWNER }), f.env, { now, fetcher })).json();
  assert.equal(ask.needPin, true); assert.equal(ask.ok, false);
  for (let i = 0; i < DAILY_LIMITS.voiceRefusalsPerHour; i++) assert.match((await (await ownerVoiceBriefing(voiceRequest({ phone: OWNER, pin: '0000' }), f.env, { now: now + i, fetcher })).json()).briefing, /not right/);
  const paused = await (await ownerVoiceBriefing(voiceRequest({ phone: OWNER, pin: '4321' }), f.env, { now: now + 100, fetcher })).json();
  assert.equal(paused.ok, false); assert.match(paused.briefing, /paused/);
  const later = await (await ownerVoiceBriefing(voiceRequest({ phone: OWNER, pin: '4 3 2 1' }), f.env, { now: now + 2 * 3600000, fetcher })).json();
  assert.equal(later.ok, true);
});

test('the spoken report reads well with nothing recorded', () => {
  const text = spokenBriefing({ today: { activity: null, money: null, team: null, calls: { connected: false }, setup: [], problems: [] }, yesterday: null, now: Date.parse(IN_DAY) });
  assert.match(text, /^Here is your AUAPW report as of 1:30 PM India time\./);
  assert.match(text, /Nothing urgent/);
});

test('API routes: owner-only, JSON writes, and the schema is in the health check', async t => {
  const f = fixture(t);
  const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
  const body = async request => request.json();
  const call = (user, path, init = {}) => handleOwnerDailyApi(new Request('https://crm.example.invalid' + path, init), f.env, user, new URL('https://crm.example.invalid' + path), { json, body, headers: new Headers(), verifySession: live(user) });
  assert.equal((await call(AGENT, '/api/owner/daily')).status, 403);
  assert.equal((await call(ADMIN, '/api/owner/daily')).status, 200);
  assert.equal((await call(ADMIN, '/api/owner/daily/report?day=2026-12-01')).status, 404);
  assert.equal((await call(ADMIN, '/api/owner/daily/settings', { method: 'POST', body: 'x' })).status, 415);
  assert.equal((await call(ADMIN, '/api/owner/daily/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ expectedRevision: 0, hour: 10 }) })).status, 200);
  assert.equal(await call(ADMIN, '/api/owner/alerts'), null);
  assert.ok(HEALTH_SCHEMAS.some(([file]) => file === 'owner-daily-schema.sql'));
});
