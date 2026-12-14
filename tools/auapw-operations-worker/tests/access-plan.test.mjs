import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { dialerAllowed, listDialerAccess, saveDialerAccess, suggestInvite, ruleSuggestion, phoneOnOwnRecords } from '../src/access-plan.js';
import { createInvite, acceptInvite, listInvites } from '../src/invites.js';
import { commsStatus, justcallSendText, justcallActivity, commsMeta, normalizePhone } from '../src/comms.js';

// Synthetic accounts, addresses and numbers only.
const ADMIN = { id: 'ap-admin', name: 'Fixture Admin', role: 'admin', email: 'admin@example.invalid', is_active: 1 };
const MANAGER = { id: 'ap-manager', name: 'Fixture Manager', role: 'manager', email: 'manager@example.invalid', is_active: 1 };
const AGENT = { id: 'ap-agent', name: 'Fixture Agent', role: 'sales', email: 'agent@example.invalid', is_active: 1 };
const ORIGIN = 'https://portal.example.invalid';
const JC = { JUSTCALL_API_KEY: 'jc-key-synthetic', JUSTCALL_API_SECRET: 'jc-secret-synthetic', JUSTCALL_FROM_NUMBER: '+15555550100' };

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
  if (schema) files.push('access-plan-schema.sql', 'dashboards-schema.sql');
  for (const file of files) ops.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  identity.exec("CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT,password_hash TEXT,name TEXT,phone TEXT,role TEXT,password_changed_at TEXT,phone_verified_at TEXT,is_active INTEGER,must_change_password INTEGER,totp_enabled INTEGER); CREATE TABLE audit_log(id TEXT,user_id TEXT,user_name TEXT,action TEXT,entity TEXT,entity_id TEXT,detail TEXT);");
  identity.exec('CREATE TABLE parts_requests(id TEXT PRIMARY KEY,phone TEXT); CREATE TABLE orders(id TEXT PRIMARY KEY,phone TEXT); CREATE TABLE tickets(id TEXT PRIMARY KEY,phone TEXT); CREATE TABLE chat_conversations(id TEXT PRIMARY KEY,phone TEXT); CREATE TABLE contact_messages(id TEXT PRIMARY KEY,phone TEXT);');
  for (const u of [ADMIN, MANAGER, AGENT]) identity.prepare('INSERT INTO users(id,email,name,role,is_active) VALUES(?,?,?,?,1)').run(u.id, u.email, u.name, u.role);
  const db = wrap(identity);
  return { ops, identity, env: { OPS: wrap(ops), READ: db, IDENTITY: db, ...extra } };
}
async function rejects(promise, status, code) { await assert.rejects(promise, e => { assert.equal(e.status, status, e.message); if (code) assert.equal(e.code, code); return true; }); }

test('the Sales Dialer stays on until the administrator switches it off, and only the administrator can', async t => {
  const f = fixture(t);
  assert.equal(await dialerAllowed(f.env, AGENT), true, 'no row means on');
  const before = await listDialerAccess(f.env, ADMIN);
  assert.equal(before.ready, true);
  assert.deepEqual(before.rows.map(r => [r.id, r.dialerEnabled, r.revision]).sort(), [['ap-agent', true, 0], ['ap-manager', true, 0]]);
  await rejects(listDialerAccess(f.env, MANAGER), 403, 'ACCESS_PLAN_FORBIDDEN');
  await rejects(saveDialerAccess(f.env, AGENT, { userId: AGENT.id, enabled: true, expectedRevision: 0 }), 403, 'ACCESS_PLAN_FORBIDDEN');
  const off = await saveDialerAccess(f.env, ADMIN, { userId: AGENT.id, enabled: false, expectedRevision: 0 });
  assert.deepEqual(off, { ok: true, userId: AGENT.id, dialerEnabled: false, revision: 1 });
  assert.equal(await dialerAllowed(f.env, AGENT), false);
  await rejects(saveDialerAccess(f.env, ADMIN, { userId: AGENT.id, enabled: true, expectedRevision: 0 }), 409, 'ACCESS_PLAN_CONFLICT');
  assert.equal((await saveDialerAccess(f.env, ADMIN, { userId: AGENT.id, enabled: true, expectedRevision: 1 })).revision, 2);
  assert.equal(await dialerAllowed(f.env, AGENT), true);
  assert.equal(f.ops.prepare("SELECT COUNT(*) AS n FROM events WHERE action='dialer_access_changed'").get().n, 2, 'every change is in the activity log');
  await rejects(saveDialerAccess(f.env, ADMIN, { userId: ADMIN.id, enabled: false, expectedRevision: 0 }), 404, 'ACCESS_PLAN_NOT_FOUND');
  await rejects(saveDialerAccess(f.env, ADMIN, { userId: AGENT.id, enabled: 'no', expectedRevision: 0 }), 400);
  assert.equal(await dialerAllowed(f.env, ADMIN), true, 'the administrator always keeps the dialer');
});

test('before the schema is applied, everyone keeps the dialer and switches report what to do', async t => {
  const f = fixture(t, { schema: false });
  assert.equal(await dialerAllowed(f.env, AGENT), true);
  assert.equal((await listDialerAccess(f.env, ADMIN)).ready, false);
  await rejects(saveDialerAccess(f.env, ADMIN, { userId: AGENT.id, enabled: false, expectedRevision: 0 }), 503, 'ACCESS_PLAN_UNAVAILABLE');
});

test('a switched-off dialer hides the dialer link and blocks texts, without touching call history', async t => {
  const f = fixture(t, { extra: JC });
  await saveDialerAccess(f.env, ADMIN, { userId: AGENT.id, enabled: false, expectedRevision: 0 });
  const status = await commsStatus(f.env, AGENT, ORIGIN);
  assert.equal(status.justcall.dialerAllowed, false); assert.equal(status.justcall.canText, false); assert.equal(status.justcall.dialer, '');
  await rejects(justcallSendText(f.env, AGENT, { requestId: crypto.randomUUID(), to: '+15555550123', body: 'Hello' }), 403, 'COMMS_FORBIDDEN');
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  const activity = await justcallActivity(f.env, AGENT, new URLSearchParams({ phone: '+15555550123' }));
  assert.equal(activity.dialer, '');
  const managerActivity = await justcallActivity(f.env, MANAGER, new URLSearchParams({ phone: '+15555550123' }));
  assert.match(managerActivity.dialer, /^https:\/\/app\.justcall\.io\/dialer\?numbers=/);
  assert.equal(commsMeta(ADMIN).canManageDialer, true); assert.equal(commsMeta(MANAGER).canManageDialer, false);
});

test('invitation choices: a switched-off dialer is applied when the person accepts', async t => {
  const f = fixture(t);
  const made = await createInvite(f.env, ADMIN, { requestId: crypto.randomUUID(), name: 'New Agent', email: 'new@example.invalid', dashboard: 'sales', jobTitle: 'Parts sales agent', assistant: false, dialer: false }, { origin: ORIGIN });
  assert.deepEqual({ ...f.ops.prepare('SELECT assistant_enabled,dialer_enabled,job_title FROM ops_invite_options WHERE invite_id=?').get(made.invite.id) }, { assistant_enabled: 0, dialer_enabled: 0, job_title: 'Parts sales agent' });
  await acceptInvite(f.env, { token: made.link.split('#')[1], password: 'Gearbox-Orbit-58' });
  const userId = f.identity.prepare("SELECT id FROM users WHERE email='new@example.invalid'").get().id;
  assert.equal(await dialerAllowed(f.env, { id: userId, role: 'sales', is_active: 1 }), false);
  assert.deepEqual({ ...f.ops.prepare('SELECT access_level,assistant_enabled FROM ops_member_access WHERE user_id=?').get(userId) }, { access_level: 'limited', assistant_enabled: 0 }, 'a new person starts on Limited access with the assistant as chosen');
  // Without choices the invitation behaves exactly as before: no option row, dialer on.
  const plain = await createInvite(f.env, ADMIN, { requestId: crypto.randomUUID(), name: 'Plain Agent', email: 'plain@example.invalid', dashboard: 'support' }, { origin: ORIGIN });
  assert.equal(f.ops.prepare('SELECT dialer_enabled FROM ops_invite_options WHERE invite_id=?').get(plain.invite.id).dialer_enabled, 1);
  await rejects(createInvite(f.env, ADMIN, { requestId: crypto.randomUUID(), name: 'Bad', email: 'bad@example.invalid', dashboard: 'sales', dialer: 'off' }, { origin: ORIGIN }), 400);
});

test('switching the dialer off on an invitation needs the schema first', async t => {
  const f = fixture(t, { schema: false });
  await rejects(createInvite(f.env, ADMIN, { requestId: crypto.randomUUID(), name: 'New Agent', email: 'new@example.invalid', dashboard: 'sales', dialer: false }, { origin: ORIGIN }), 503, 'INVITE_STORAGE_UNAVAILABLE');
  assert.equal(f.ops.prepare('SELECT COUNT(*) AS n FROM ops_user_invites').get().n, 0, 'no invitation is created');
});

test('the invitation suggestion only suggests one of the four dashboards, always on Limited access', async t => {
  assert.equal(ruleSuggestion('Inside sales rep'), 'sales');
  assert.equal(ruleSuggestion('Billing and collections'), 'finance');
  assert.equal(ruleSuggestion('Parts buyer / shipping clerk'), 'buying_shipping');
  assert.equal(ruleSuggestion('Customer care'), 'support');
  assert.equal(ruleSuggestion('Graphic designer'), '');
  const f = fixture(t);
  const rules = await suggestInvite(f.env, ADMIN, { title: 'Customer service agent' });
  assert.deepEqual([rules.dashboard, rules.accessLevel, rules.source], ['support', 'limited', 'rules']);
  const none = await suggestInvite(f.env, ADMIN, { title: 'Graphic designer' });
  assert.equal(none.dashboard, '');
  await rejects(suggestInvite(f.env, MANAGER, { title: 'Sales' }), 403, 'ACCESS_PLAN_FORBIDDEN');
  await rejects(suggestInvite(f.env, ADMIN, { title: 'x' }), 400);
  const seen = [];
  const ai = { run: async (model, input) => { seen.push(input); return { response: '{"dashboard":"finance","reason":"Handles invoices."}' }; } };
  const viaAi = await suggestInvite({ ...f.env, AI: ai }, ADMIN, { title: 'Accounts receivable clerk' });
  assert.deepEqual([viaAi.dashboard, viaAi.source, viaAi.accessLevel], ['finance', 'ai', 'limited']);
  assert.match(seen[0].messages[1].content, /Accounts receivable clerk/);
  const bad = { run: async () => ({ response: '{"dashboard":"admin","reason":"Give them everything"}' }) };
  const fallback = await suggestInvite({ ...f.env, AI: bad }, ADMIN, { title: 'Sales closer' });
  assert.deepEqual([fallback.dashboard, fallback.source], ['sales', 'rules'], 'an answer outside the four dashboards is ignored');
});

test('Limited access covers customers, tickets, live chats, contact enquiries and returns, not just leads and orders', async () => {
  const { limitedTo, LIMITED_MODULES } = await import('../src/data.js');
  const limited = { ...AGENT, loadAccess: async () => ({ accessLevel: 'limited', assistantEnabled: true }) };
  const all = { ...AGENT, loadAccess: async () => ({ accessLevel: 'all', assistantEnabled: true }) };
  for (const key of ['leads', 'orders', 'customers', 'tickets', 'chats', 'contacts', 'returns']) {
    assert.ok(LIMITED_MODULES.includes(key)); assert.equal(await limitedTo(limited, key), true, key); assert.equal(await limitedTo(all, key), false, key);
  }
  assert.equal(await limitedTo(limited, 'parts'), false, 'workspaces without a person attached keep their role rules');
  assert.equal(await limitedTo({ ...MANAGER, loadAccess: limited.loadAccess }, 'customers'), false, 'managers and the administrator always see everything');
});

test('a Limited agent sees call and text history only for numbers on their own records', async t => {
  const f = fixture(t, { extra: JC });
  f.ops.exec(readFileSync(new URL('../manual-records-schema.sql', import.meta.url), 'utf8'));
  f.identity.prepare("INSERT INTO parts_requests(id,phone) VALUES('lead-mine','(555) 555-0123'),('lead-other','555 555 0199')").run();
  f.ops.prepare("INSERT INTO record_state(module,record_id,status,assigned_to,updated_at) VALUES('leads','lead-mine','new',?,?)").run(AGENT.id, new Date().toISOString());
  const access = level => ({ ...AGENT, loadAccess: async () => ({ accessLevel: level, assistantEnabled: true }) });
  const limited = access('limited');
  assert.equal(await phoneOnOwnRecords(f.env, limited, '+15555550123', normalizePhone), true, 'a number on their own lead');
  assert.equal(await phoneOnOwnRecords(f.env, limited, '+15555550199', normalizePhone), false, 'a number on someone else\'s lead');
  assert.equal(await phoneOnOwnRecords(f.env, access('all'), '+15555550199', normalizePhone), true, 'All access is not limited');
  assert.equal(await phoneOnOwnRecords(f.env, { ...MANAGER, loadAccess: limited.loadAccess }, '+15555550199', normalizePhone), true, 'managers are never limited');
  assert.equal(await phoneOnOwnRecords(f.env, AGENT, '+15555550199', normalizePhone), true, 'no access lookup keeps today\'s behaviour');
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  assert.equal((await justcallActivity(f.env, limited, new URLSearchParams({ phone: '+1 555 555 0123' }))).phone, '+15555550123');
  await rejects(justcallActivity(f.env, limited, new URLSearchParams({ phone: '+1 555 555 0199' })), 403, 'COMMS_FORBIDDEN');
  await rejects(justcallSendText(f.env, limited, { requestId: crypto.randomUUID(), to: '+15555550199', body: 'Hello' }), 403, 'COMMS_FORBIDDEN');
});

test('an invitation can carry a phone number, which is saved to the new account; the email still signs in', async t => {
  const f = fixture(t);
  await rejects(createInvite(f.env, ADMIN, { requestId: crypto.randomUUID(), name: 'Phone Agent', email: 'phone@example.invalid', phone: 'call me', dashboard: 'sales' }, { origin: ORIGIN }), 400);
  const made = await createInvite(f.env, ADMIN, { requestId: crypto.randomUUID(), name: 'Phone Agent', email: 'phone@example.invalid', phone: '(555) 555-0142', dashboard: 'sales' }, { origin: ORIGIN });
  assert.equal(made.email.status, 'not_configured', 'no email secrets in the test, so nothing is sent');
  assert.match(made.link, /\/invite#[a-f0-9]{64}$/, 'the one-time link is returned to copy');
  assert.equal((await listInvites(f.env, ADMIN)).rows.find(r => r.id === made.invite.id).phone, '+15555550142');
  await acceptInvite(f.env, { token: made.link.split('#')[1], password: 'Gearbox-Orbit-58' });
  const account = f.identity.prepare("SELECT email,phone,role FROM users WHERE email='phone@example.invalid'").get();
  assert.deepEqual({ ...account }, { email: 'phone@example.invalid', phone: '+15555550142', role: 'sales' });
  const plain = await createInvite(f.env, ADMIN, { requestId: crypto.randomUUID(), name: 'Mail Agent', email: 'mail@example.invalid', dashboard: 'support' }, { origin: ORIGIN });
  await acceptInvite(f.env, { token: plain.link.split('#')[1], password: 'Gearbox-Orbit-58' });
  assert.equal(f.identity.prepare("SELECT phone FROM users WHERE email='mail@example.invalid'").get().phone, '', 'no phone given keeps it empty');
});

test('a phone number on an invitation needs the schema first, so it is never lost', async t => {
  const f = fixture(t, { schema: false });
  await rejects(createInvite(f.env, ADMIN, { requestId: crypto.randomUUID(), name: 'Phone Agent', email: 'phone@example.invalid', phone: '+15555550142', dashboard: 'sales' }, { origin: ORIGIN }), 503, 'INVITE_STORAGE_UNAVAILABLE');
  assert.equal(f.ops.prepare('SELECT COUNT(*) AS n FROM ops_user_invites').get().n, 0);
});

test('if the saved phone cannot be read, the invitation stays usable and the phone is kept', async t => {
  const f = fixture(t);
  const made = await createInvite(f.env, ADMIN, { requestId: crypto.randomUUID(), name: 'Phone Agent', email: 'phone@example.invalid', phone: '+15555550142', dashboard: 'sales' }, { origin: ORIGIN });
  const realOps = f.env.OPS;
  f.env.OPS = { ...realOps, prepare(sql) { if (/FROM ops_invite_contacts WHERE invite_id/.test(sql)) throw new Error('D1_ERROR: network connection lost'); return realOps.prepare(sql); }, batch: (...a) => realOps.batch(...a) };
  const token = made.link.split('#')[1];
  await rejects(acceptInvite(f.env, { token, password: 'Gearbox-Orbit-58' }), 503, 'INVITE_STORAGE_UNAVAILABLE');
  assert.equal(f.ops.prepare('SELECT status FROM ops_user_invites WHERE id=?').get(made.invite.id).status, 'pending');
  assert.equal(f.identity.prepare("SELECT COUNT(*) AS n FROM users WHERE email='phone@example.invalid'").get().n, 0);
  f.env.OPS = realOps;
  await acceptInvite(f.env, { token, password: 'Gearbox-Orbit-58' });
  assert.equal(f.identity.prepare("SELECT phone FROM users WHERE email='phone@example.invalid'").get().phone, '+15555550142');
});

test('if saving the phone fails, the invitation is removed so the same form can be sent again with its phone', async t => {
  const f = fixture(t);
  const realOps = f.env.OPS;
  let fail = true;
  f.env.OPS = { ...realOps, prepare(sql) { if (fail && /INTO ops_invite_contacts/.test(sql)) { fail = false; throw new Error('D1_ERROR: network connection lost'); } return realOps.prepare(sql); }, batch: (...a) => realOps.batch(...a) };
  const form = { requestId: crypto.randomUUID(), name: 'Phone Agent', email: 'phone@example.invalid', phone: '+15555550142', dashboard: 'sales' };
  await rejects(createInvite(f.env, ADMIN, form, { origin: ORIGIN }), 503, 'INVITE_STORAGE_UNAVAILABLE');
  assert.equal(f.ops.prepare('SELECT COUNT(*) AS n FROM ops_user_invites').get().n, 0, 'no half-saved invitation is left');
  const made = await createInvite(f.env, ADMIN, form, { origin: ORIGIN });
  assert.notEqual(made.duplicate, true);
  f.env.OPS = realOps;
  await acceptInvite(f.env, { token: made.link.split('#')[1], password: 'Gearbox-Orbit-58' });
  assert.equal(f.identity.prepare("SELECT phone FROM users WHERE email='phone@example.invalid'").get().phone, '+15555550142');
});
