import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createInvite, acceptInvite, listInvites, resendInvite, revokeInvite, checkInvite } from '../src/invites.js';
import { canInvite, listInvitePermissions, saveInvitePermission, staffEmailDomains } from '../src/user-setup.js';

// User setup controls. Synthetic accounts, addresses and numbers only.
const ADMIN = { id: 'ap-admin', name: 'Fixture Admin', role: 'admin', email: 'admin@example.invalid', is_active: 1 };
const MANAGER = { id: 'ap-manager', name: 'Fixture Manager', role: 'manager', email: 'manager@example.invalid', is_active: 1 };
const AGENT = { id: 'ap-agent', name: 'Fixture Agent', role: 'sales', email: 'agent@example.invalid', is_active: 1 };
const ORIGIN = 'https://portal.example.invalid';

function wrap(db) {
  return {
    prepare(sql) {
      const bound = values => ({
        bind: (...params) => bound(params),
        async first() { return db.prepare(sql).get(...values) || null; },
        async all() { return { results: db.prepare(sql).all(...values) }; },
        async run() { return { meta: { changes: Number(db.prepare(sql).run(...values).changes) } }; },
        _exec() { return db.prepare(sql).run(...values); }
      });
      return bound([]);
    },
    async batch(list) { db.exec('BEGIN'); try { const out = list.map(s => ({ success: true, meta: { changes: Number(s._exec().changes) } })); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; } }
  };
}
function fixture(t, { schema = true, extra = {} } = {}) {
  const ops = new DatabaseSync(':memory:'), identity = new DatabaseSync(':memory:');
  t.after(() => { ops.close(); identity.close(); });
  const files = ['schema.sql', 'oversight-schema.sql', 'collaboration-schema.sql', 'finance-schema.sql', 'crm-schema.sql', 'comms-schema.sql'];
  if (schema) files.push('access-plan-schema.sql', 'dashboards-schema.sql', 'user-setup-schema.sql');
  for (const file of files) ops.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  identity.exec("CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT,password_hash TEXT,name TEXT,phone TEXT,role TEXT,password_changed_at TEXT,phone_verified_at TEXT,is_active INTEGER,must_change_password INTEGER,totp_enabled INTEGER); CREATE TABLE audit_log(id TEXT,user_id TEXT,user_name TEXT,action TEXT,entity TEXT,entity_id TEXT,detail TEXT);");
  identity.exec('CREATE TABLE parts_requests(id TEXT PRIMARY KEY,phone TEXT); CREATE TABLE orders(id TEXT PRIMARY KEY,phone TEXT); CREATE TABLE tickets(id TEXT PRIMARY KEY,phone TEXT); CREATE TABLE chat_conversations(id TEXT PRIMARY KEY,phone TEXT); CREATE TABLE contact_messages(id TEXT PRIMARY KEY,phone TEXT);');
  for (const u of [ADMIN, MANAGER, AGENT]) identity.prepare('INSERT INTO users(id,email,name,role,is_active) VALUES(?,?,?,?,1)').run(u.id, u.email, u.name, u.role);
  const db = wrap(identity);
  return { ops, identity, env: { OPS: wrap(ops), READ: db, IDENTITY: db, ...extra } };
}
async function rejects(promise, status, code) { await assert.rejects(promise, e => { assert.equal(e.status, status, e.message); if (code) assert.equal(e.code, code); return true; }); }

const rid = () => crypto.randomUUID();
const PW = 'Gearbox-Orbit-58';
const tokenOf = made => made.link.split('#')[1];

test('the administrator can set a JustCall number and login on an invitation; they become the new person\'s call settings', async t => {
  const f = fixture(t);
  await rejects(createInvite(f.env, ADMIN, { requestId: rid(), name: 'Line Agent', email: 'line@example.invalid', dashboard: 'sales', justcallLine: 'call me' }, { origin: ORIGIN }), 400);
  await rejects(createInvite(f.env, ADMIN, { requestId: rid(), name: 'Line Agent', email: 'line@example.invalid', dashboard: 'sales', justcallEmail: 'not-an-email' }, { origin: ORIGIN }), 400);
  const made = await createInvite(f.env, ADMIN, { requestId: rid(), name: 'Line Agent', email: 'line@example.invalid', dashboard: 'sales', justcallLine: '(555) 555-0177', justcallEmail: 'Line@Example.invalid' }, { origin: ORIGIN });
  await acceptInvite(f.env, { token: tokenOf(made), password: PW });
  const id = f.identity.prepare("SELECT id FROM users WHERE email='line@example.invalid'").get().id;
  const prefs = JSON.parse(f.ops.prepare('SELECT preferences_json FROM ops_communication_preferences WHERE user_id=?').get(id).preferences_json);
  assert.equal(prefs.justcallLine, '+15555550177');
  assert.equal(prefs.justcallEmail, 'line@example.invalid');
  const plain = await createInvite(f.env, ADMIN, { requestId: rid(), name: 'Plain Agent', email: 'plain@example.invalid', dashboard: 'support' }, { origin: ORIGIN });
  await acceptInvite(f.env, { token: tokenOf(plain), password: PW });
  const plainId = f.identity.prepare("SELECT id FROM users WHERE email='plain@example.invalid'").get().id;
  assert.equal(f.ops.prepare('SELECT COUNT(*) AS n FROM ops_communication_preferences WHERE user_id=?').get(plainId).n, 0, 'no JustCall choices leaves the settings untouched');
});

test('a JustCall choice on an invitation needs the schema first; nothing else changes without it', async t => {
  const f = fixture(t);
  f.ops.exec('DROP TABLE ops_invite_setup');
  await rejects(createInvite(f.env, ADMIN, { requestId: rid(), name: 'Line Agent', email: 'line@example.invalid', dashboard: 'sales', justcallLine: '+15555550177' }, { origin: ORIGIN }), 503, 'USER_SETUP_UNAVAILABLE');
  assert.equal(f.ops.prepare('SELECT COUNT(*) AS n FROM ops_user_invites').get().n, 0);
  const made = await createInvite(f.env, ADMIN, { requestId: rid(), name: 'Plain Agent', email: 'plain@example.invalid', dashboard: 'sales' }, { origin: ORIGIN });
  await acceptInvite(f.env, { token: tokenOf(made), password: PW });
});

test('with a company email domain set, invitations must use it; without it any email works as today', async t => {
  const f = fixture(t, { extra: { STAFF_EMAIL_DOMAINS: '@Example.Invalid, not a domain' } });
  assert.deepEqual(staffEmailDomains(f.env), ['example.invalid']);
  await rejects(createInvite(f.env, ADMIN, { requestId: rid(), name: 'Outside', email: 'someone@gmail.example', dashboard: 'sales' }, { origin: ORIGIN }), 400, 'USER_SETUP_EMAIL_DOMAIN');
  await createInvite(f.env, ADMIN, { requestId: rid(), name: 'Inside', email: 'inside@example.invalid', dashboard: 'sales' }, { origin: ORIGIN });
  assert.deepEqual((await listInvites(f.env, ADMIN)).emailDomains, ['example.invalid']);
  assert.deepEqual(staffEmailDomains({}), []);
});

test('the administrator can invite a team manager, who joins as manager of that team with All access', async t => {
  const f = fixture(t);
  await rejects(createInvite(f.env, ADMIN, { requestId: rid(), name: 'Money Manager', email: 'mm@example.invalid', dashboard: 'finance', asManager: true }, { origin: ORIGIN }), 400);
  const made = await createInvite(f.env, ADMIN, { requestId: rid(), name: 'New Manager', email: 'newmgr@example.invalid', dashboard: 'sales', asManager: true }, { origin: ORIGIN });
  assert.equal((await listInvites(f.env, ADMIN)).rows[0].dashboardLabel, 'Sales manager');
  assert.equal((await checkInvite(f.env, { token: tokenOf(made) })).dashboard, 'Sales manager');
  assert.match(made.email.mailto, /Sales%20manager/);
  await acceptInvite(f.env, { token: tokenOf(made), password: PW });
  const u = f.identity.prepare("SELECT id,role FROM users WHERE email='newmgr@example.invalid'").get();
  assert.equal(u.role, 'manager');
  assert.deepEqual({ ...f.ops.prepare('SELECT team,is_manager FROM ops_team_members WHERE user_id=?').get(u.id) }, { team: 'sales', is_manager: 1 });
  assert.equal(f.ops.prepare('SELECT access_level FROM ops_member_access WHERE user_id=?').get(u.id).access_level, 'all');
});

test('a manager invites only after the administrator allows it, only agents, and sees only their own invitations', async t => {
  const f = fixture(t);
  assert.equal(await canInvite(f.env, MANAGER), false);
  await rejects(listInvites(f.env, MANAGER), 403, 'INVITE_FORBIDDEN');
  await rejects(createInvite(f.env, MANAGER, { requestId: rid(), name: 'Too Soon', email: 'soon@example.invalid', dashboard: 'sales' }, { origin: ORIGIN }), 403, 'INVITE_FORBIDDEN');
  await rejects(listInvitePermissions(f.env, MANAGER), 403, 'USER_SETUP_FORBIDDEN');
  await rejects(saveInvitePermission(f.env, ADMIN, { userId: AGENT.id, canInvite: true, expectedRevision: 0 }), 404, 'USER_SETUP_NOT_FOUND');
  const list = await listInvitePermissions(f.env, ADMIN);
  assert.deepEqual(list.managers.map(m => [m.userId, m.canInvite, m.revision]), [[MANAGER.id, false, 0]]);
  assert.equal((await saveInvitePermission(f.env, ADMIN, { userId: MANAGER.id, canInvite: true, expectedRevision: 0 })).revision, 1);
  await rejects(saveInvitePermission(f.env, ADMIN, { userId: MANAGER.id, canInvite: false, expectedRevision: 0 }), 409, 'USER_SETUP_CONFLICT');
  assert.equal(await canInvite(f.env, MANAGER), true);
  const mine = await listInvites(f.env, MANAGER);
  assert.ok(!mine.dashboards.some(d => d.value === 'finance' || d.managerLabel), 'managers invite agents only');
  assert.ok((await listInvites(f.env, ADMIN)).dashboards.some(d => d.managerLabel === 'Sales manager'));
  assert.equal(mine.canManageInviters, false);
  await rejects(createInvite(f.env, MANAGER, { requestId: rid(), name: 'Another Manager', email: 'm2@example.invalid', dashboard: 'sales', asManager: true }, { origin: ORIGIN }), 403, 'INVITE_FORBIDDEN');
  await rejects(createInvite(f.env, MANAGER, { requestId: rid(), name: 'Money Agent', email: 'money@example.invalid', dashboard: 'finance' }, { origin: ORIGIN }), 403, 'INVITE_FORBIDDEN');
  const byManager = await createInvite(f.env, MANAGER, { requestId: rid(), name: 'Team Agent', email: 'team@example.invalid', dashboard: 'sales', justcallLine: '+15555550188' }, { origin: ORIGIN });
  const byAdmin = await createInvite(f.env, ADMIN, { requestId: rid(), name: 'Admin Agent', email: 'adm@example.invalid', dashboard: 'support' }, { origin: ORIGIN });
  assert.deepEqual((await listInvites(f.env, MANAGER)).rows.map(r => r.email), ['team@example.invalid']);
  assert.equal((await listInvites(f.env, ADMIN)).rows.length, 2);
  await rejects(resendInvite(f.env, MANAGER, byAdmin.invite.id, { origin: ORIGIN }), 404);
  await rejects(revokeInvite(f.env, MANAGER, byAdmin.invite.id), 404);
  assert.equal((await listInvites(f.env, ADMIN)).rows.find(r => r.id === byAdmin.invite.id).status, 'pending', 'a manager cannot cancel the administrator\'s invitation');
  await acceptInvite(f.env, { token: tokenOf(byManager), password: PW });
  const agentId = f.identity.prepare("SELECT id FROM users WHERE email='team@example.invalid'").get().id;
  assert.equal(f.ops.prepare('SELECT access_level FROM ops_member_access WHERE user_id=?').get(agentId).access_level, 'limited', 'people a manager invites start Limited');
  await saveInvitePermission(f.env, ADMIN, { userId: MANAGER.id, canInvite: false, expectedRevision: 1 });
  await rejects(listInvites(f.env, MANAGER), 403, 'INVITE_FORBIDDEN');
  await rejects(listInvites(f.env, AGENT), 403, 'INVITE_FORBIDDEN');
});
