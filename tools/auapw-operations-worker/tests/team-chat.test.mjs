import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { listTeamChat, listTeamMessages, postTeamMessage, markTeamChannelRead, getNotifications, markNotificationsSeen, dmChannel, parseDm, allowedChannels } from '../src/team-chat.js';

// Synthetic accounts only.
const ADMIN = { id: 'u-admin', name: 'Fixture Admin', role: 'admin', is_active: 1 };
const SALES = { id: 'u-sales', name: 'Fixture Sales', role: 'sales', is_active: 1 };
const STAFF = { id: 'u-staff', name: 'Fixture Staff', role: 'staff', is_active: 1 };
const OTHER = { id: 'u-other', name: 'Fixture Other', role: 'staff', is_active: 1 };
const rid = () => crypto.randomUUID();

function wrap(db) {
  return { prepare(sql) { const bound = values => ({ bind: (...p) => bound(p), async first() { return db.prepare(sql).get(...values) || null; }, async all() { return { results: db.prepare(sql).all(...values) }; }, async run() { return { meta: { changes: Number(db.prepare(sql).run(...values).changes) } }; } }); return bound([]); } };
}
function fixture(t, { schema = true } = {}) {
  const ops = new DatabaseSync(':memory:'), read = new DatabaseSync(':memory:');
  t.after(() => { ops.close(); read.close(); });
  for (const file of ['schema.sql', 'oversight-schema.sql', 'collaboration-schema.sql', 'routing-schema.sql', 'crm-schema.sql', 'finance-schema.sql', ...(schema ? ['team-chat-schema.sql'] : [])]) ops.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  read.exec('CREATE TABLE users(id TEXT PRIMARY KEY,name TEXT,role TEXT,is_active INTEGER)');
  for (const u of [ADMIN, SALES, STAFF, OTHER]) read.prepare('INSERT INTO users VALUES(?,?,?,?)').run(u.id, u.name, u.role, 1);
  read.prepare('INSERT INTO users VALUES(?,?,?,?)').run('u-gone', 'Former Member', 'staff', 0);
  return { ops, env: { OPS: wrap(ops), READ: wrap(read) } };
}
async function rejects(promise, status, code) { await assert.rejects(promise, e => { assert.equal(e.status, status, e.message); if (code) assert.equal(e.code, code); return true; }); }
const q = channel => new URLSearchParams({ channel });

test('direct-message keys are shared by both people and cannot be forged', () => {
  assert.equal(dmChannel('b', 'a'), 'dm:a|b'); assert.equal(dmChannel('a', 'b'), 'dm:a|b');
  assert.deepEqual(parseDm('dm:a|b'), ['a', 'b']);
  for (const bad of ['dm:b|a', 'dm:a|a', 'dm:a|b|c', 'general', 'dm:a', 'dm:a b|c']) assert.equal(parseDm(bad), null, bad);
});

test('channels follow team membership; managers and admins see every channel', async t => {
  const f = fixture(t);
  assert.deepEqual([...await allowedChannels(f.env, STAFF)], ['general']);
  assert.deepEqual([...await allowedChannels(f.env, SALES)].sort(), ['general', 'sales']);
  f.ops.prepare("INSERT INTO ops_department_members(user_id,department,updated_by,updated_at) VALUES(?, 'buying', 'x', 'now')").run(STAFF.id);
  f.ops.prepare("INSERT INTO ops_finance_members(user_id,updated_by,updated_at) VALUES(?, 'x', 'now')").run(STAFF.id);
  assert.deepEqual([...await allowedChannels(f.env, STAFF)].sort(), ['buying', 'finance', 'general']);
  assert.equal((await allowedChannels(f.env, ADMIN)).size, 7);
  await rejects(listTeamMessages(f.env, STAFF, q('managers')), 403, 'TEAM_CHAT_CHANNEL_FORBIDDEN');
  await rejects(postTeamMessage(f.env, SALES, { channel: 'support', body: 'hi', requestId: rid() }), 403, 'TEAM_CHAT_CHANNEL_FORBIDDEN');
  await rejects(listTeamChat(f.env, { id: 'c1', role: 'customer' }), 403, 'TEAM_CHAT_FORBIDDEN');
  await rejects(listTeamChat(f.env, null), 401, 'TEAM_CHAT_UNAUTHORIZED');
});

test('team messages are saved once, counted unread for others and cleared when read', async t => {
  const f = fixture(t);
  const requestId = rid();
  const sent = await postTeamMessage(f.env, SALES, { channel: 'general', body: '  Truck from the yard arrives at 3pm  ', requestId });
  assert.equal(sent.message.body, 'Truck from the yard arrives at 3pm'); assert.equal(sent.message.mine, true); assert.equal(sent.duplicate, false);
  const again = await postTeamMessage(f.env, SALES, { channel: 'general', body: 'Truck from the yard arrives at 3pm', requestId });
  assert.equal(again.duplicate, true); assert.equal(again.message.id, sent.message.id);
  await rejects(postTeamMessage(f.env, STAFF, { channel: 'general', body: 'reuse', requestId }), 409, 'TEAM_CHAT_REQUEST_REUSED');
  assert.equal(f.ops.prepare('SELECT count(*) AS n FROM ops_team_chat_messages').get().n, 1);

  const forStaff = await listTeamChat(f.env, STAFF);
  assert.equal(forStaff.storageReady, true);
  assert.equal(forStaff.channels.find(c => c.id === 'general').unread, 1);
  assert.equal(forStaff.totalUnread, 1);
  assert.equal((await listTeamChat(f.env, SALES)).totalUnread, 0, 'your own message is never unread');
  const read = await listTeamMessages(f.env, STAFF, q('general'));
  assert.equal(read.messages.length, 1); assert.equal(read.messages[0].mine, false); assert.equal(read.messages[0].senderName, 'Fixture Sales');
  await markTeamChannelRead(f.env, STAFF, { channel: 'general' });
  assert.equal((await listTeamChat(f.env, STAFF)).totalUnread, 0);

  const after = await listTeamMessages(f.env, STAFF, new URLSearchParams({ channel: 'general', after: sent.message.createdAt }));
  assert.equal(after.messages.length, 0, 'live updates only return newer messages');
  await rejects(postTeamMessage(f.env, SALES, { channel: 'general', body: '   ', requestId: rid() }), 400);
  await rejects(postTeamMessage(f.env, SALES, { channel: 'general', body: 'x'.repeat(2001), requestId: rid() }), 400);
  await rejects(postTeamMessage(f.env, SALES, { channel: 'general', body: 'ok', requestId: 'bad id' }), 400);
});

test('direct messages are private to the two people and only reach active colleagues', async t => {
  const f = fixture(t);
  const channel = dmChannel(SALES.id, STAFF.id);
  await postTeamMessage(f.env, SALES, { channel, body: 'Can you check the VIN on the Camry order?', requestId: rid() });
  await rejects(listTeamMessages(f.env, OTHER, q(channel)), 403, 'TEAM_CHAT_CHANNEL_FORBIDDEN');
  await rejects(listTeamMessages(f.env, ADMIN, q(channel)), 403, 'TEAM_CHAT_CHANNEL_FORBIDDEN');
  await rejects(postTeamMessage(f.env, SALES, { channel: dmChannel(SALES.id, 'u-gone'), body: 'hi', requestId: rid() }), 404, 'TEAM_CHAT_PERSON_NOT_FOUND');
  const staffView = await listTeamChat(f.env, STAFF);
  const fromSales = staffView.people.find(p => p.id === SALES.id);
  assert.equal(fromSales.unread, 1); assert.equal(fromSales.channel, channel);
  assert.ok(!staffView.people.some(p => p.id === 'u-gone' || p.id === STAFF.id), 'directory lists active colleagues only, without yourself');
  assert.ok(!('email' in fromSales), 'no contact details are shared');
  const dm = await listTeamMessages(f.env, STAFF, q(channel));
  assert.equal(dm.with.id, SALES.id); assert.equal(dm.messages.length, 1);
});

test('sending is rate limited per person', async t => {
  const f = fixture(t);
  for (let i = 0; i < 20; i++) await postTeamMessage(f.env, SALES, { channel: 'general', body: 'm' + i, requestId: rid() });
  await rejects(postTeamMessage(f.env, SALES, { channel: 'general', body: 'one more', requestId: rid() }), 429, 'TEAM_CHAT_RATE_LIMITED');
});

test('missing team chat storage is reported clearly', async t => {
  const f = fixture(t, { schema: false });
  assert.equal((await listTeamChat(f.env, STAFF)).storageReady, false);
  await rejects(postTeamMessage(f.env, STAFF, { channel: 'general', body: 'hi', requestId: rid() }), 503, 'TEAM_CHAT_STORAGE_UNAVAILABLE');
  const bell = await getNotifications(f.env, STAFF);
  assert.deepEqual(bell.items, []); assert.equal(bell.unread, 0);
});

test('the bell shows chat, assigned work, due follow-ups and colleague notes for this person only', async t => {
  const f = fixture(t);
  const now = new Date().toISOString(), past = new Date(Date.now() - 3600e3).toISOString();
  await postTeamMessage(f.env, SALES, { channel: dmChannel(SALES.id, STAFF.id), body: 'Please call the yard back', requestId: rid() });
  f.ops.prepare("INSERT INTO ops_work_assignments(id,module,record_id,origin,assigned_to,assigned_role,sequence,created_at) VALUES('a1','orders','1042','source',?,'staff',1,?)").run(STAFF.id, now);
  f.ops.prepare("INSERT INTO ops_work_assignments(id,module,record_id,origin,assigned_to,assigned_role,sequence,created_at) VALUES('a2','leads','77','source',?,'staff',2,?)").run(OTHER.id, now);
  f.ops.prepare("INSERT INTO ops_crm_followups(id,module,record_id,kind,title,note,due_at,status,revision,last_request_id,created_by,updated_by,created_at,updated_at) VALUES('f1','orders','1042','call','Call about the transmission','',?,'open',1,'r1',?,?,?,?)").run(past, STAFF.id, STAFF.id, past, past);
  f.ops.prepare("INSERT INTO ops_record_messages(id,module,record_id,actor_id,actor_name,actor_role,body,request_id,created_at) VALUES('m1','orders','1042',?,'Fixture Sales','sales','Customer confirmed the ZIP','rq1',?)").run(SALES.id, now);
  f.ops.prepare("INSERT INTO ops_record_messages(id,module,record_id,actor_id,actor_name,actor_role,body,request_id,created_at) VALUES('m2','leads','77',?,'Fixture Sales','sales','Not for staff','rq2',?)").run(SALES.id, now);

  const bell = await getNotifications(f.env, STAFF);
  const kinds = bell.items.map(i => i.kind).sort();
  assert.deepEqual(kinds, ['assignment', 'chat', 'followup', 'message']);
  assert.equal(bell.unread, 4); assert.equal(bell.chatUnread, 1);
  assert.match(bell.items.find(i => i.kind === 'chat').title, /New message from Fixture Sales/);
  assert.equal(bell.items.find(i => i.kind === 'assignment').route, 'records/orders?period=all&scope=all&recordId=1042');
  assert.ok(!bell.items.some(i => /Not for staff/.test(i.detail)), 'notes on records that are not yours stay out');

  await markNotificationsSeen(f.env, STAFF);
  const after = await getNotifications(f.env, STAFF);
  assert.equal(after.unread, 1, 'opening the bell clears work items; unread chat stays until it is read');
  await markTeamChannelRead(f.env, STAFF, { channel: dmChannel(SALES.id, STAFF.id) });
  assert.equal((await getNotifications(f.env, STAFF)).unread, 0);
  assert.equal((await getNotifications(f.env, OTHER)).items.filter(i => i.kind === 'assignment').length, 1);
});
