import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createInvite, listInvites, checkInvite, acceptInvite, resendInvite, revokeInvite, INVITE_DASHBOARDS } from '../src/invites.js';
import { financeSummary, createInvoice, sendInvoice, recordPayment, voidInvoice, listInvoices, sendCrmEmail, listEmail, PAYMENT_METHODS, invoiceEmail } from '../src/finance.js';
import { sendEmail, emailConfigured } from '../src/mailer.js';

// Synthetic accounts and example.invalid addresses only.
const ADMIN = { id: 'fin-admin', name: 'Fixture Admin', role: 'admin', email: 'admin@example.invalid', is_active: 1 };
const STAFF = { id: 'fin-staff', name: 'Fixture Staff', role: 'staff', email: 'staff@example.invalid', is_active: 1 };
const rid = () => crypto.randomUUID();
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
function fixture(t, extra = {}) {
  const ops = new DatabaseSync(':memory:'), identity = new DatabaseSync(':memory:');
  t.after(() => { ops.close(); identity.close(); });
  for (const file of ['schema.sql', 'oversight-schema.sql', 'collaboration-schema.sql', 'finance-schema.sql']) ops.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  identity.exec("CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT,password_hash TEXT,name TEXT,phone TEXT,role TEXT,password_changed_at TEXT,phone_verified_at TEXT,is_active INTEGER,must_change_password INTEGER,totp_enabled INTEGER); CREATE TABLE audit_log(id TEXT,user_id TEXT,user_name TEXT,action TEXT,entity TEXT,entity_id TEXT,detail TEXT);");
  return { ops, identity, env: { OPS: wrap(ops), IDENTITY: wrap(identity), ...extra } };
}
async function rejects(promise, status, code) { await assert.rejects(promise, e => { assert.equal(e.status, status, e.message); if (code) assert.equal(e.code, code); return true; }); }

test('an administrator invites each dashboard type; without email secrets the link is returned to copy', async t => {
  const f = fixture(t);
  assert.deepEqual(INVITE_DASHBOARDS.map(d => d.label), ['Sales agent', 'Support agent', 'Finance agent', 'Buying & Shipping']);
  await rejects(createInvite(f.env, STAFF, { requestId: rid(), name: 'New Person', email: 'new@example.invalid', dashboard: 'sales' }, { origin: ORIGIN }), 403, 'INVITE_FORBIDDEN');
  await rejects(createInvite(f.env, ADMIN, { requestId: rid(), name: 'New Person', email: 'new@example.invalid', dashboard: 'boss' }, { origin: ORIGIN }), 400);
  const made = await createInvite(f.env, ADMIN, { requestId: rid(), name: 'Fin Agent', email: 'Fin@Example.invalid', dashboard: 'finance' }, { origin: ORIGIN });
  assert.equal(made.email.status, 'not_configured'); assert.match(made.email.mailto, /^mailto:/);
  assert.match(made.link, /^https:\/\/portal\.example\.invalid\/invite#[a-f0-9]{64}$/);
  const token = made.link.split('#')[1];
  assert.equal(f.ops.prepare('SELECT COUNT(*) AS n FROM ops_user_invites WHERE token_hash=?').get(token).n, 0, 'only the hash is stored');
  await rejects(createInvite(f.env, ADMIN, { requestId: rid(), name: 'Fin Agent', email: 'fin@example.invalid', dashboard: 'finance' }, { origin: ORIGIN }), 409, 'INVITE_ALREADY_OPEN');
  assert.deepEqual(await checkInvite(f.env, { token }), { ok: true, name: 'Fin Agent', email: 'fin@example.invalid', dashboard: 'Finance agent' });
  await rejects(acceptInvite(f.env, { token, password: 'short' }), 400, 'INVITE_PASSWORD_INVALID');
  const done = await acceptInvite(f.env, { token, password: 'Gearbox-Orbit-58' });
  assert.equal(done.ok, true);
  const user = f.identity.prepare('SELECT * FROM users WHERE email=?').get('fin@example.invalid');
  assert.equal(user.role, 'staff'); assert.equal(user.must_change_password, 0); assert.match(user.password_hash, /^pbkdf2v2\$/);
  assert.equal(f.ops.prepare('SELECT COUNT(*) AS n FROM ops_finance_members WHERE user_id=?').get(user.id).n, 1);
  await rejects(acceptInvite(f.env, { token, password: 'Gearbox-Orbit-58' }), 404, 'INVITE_NOT_FOUND');
  assert.equal((await listInvites(f.env, ADMIN)).rows[0].status, 'accepted');
});

test('buying and shipping is one invitation with both teams; resend replaces the link and revoke closes it', async t => {
  const f = fixture(t);
  const first = await createInvite(f.env, ADMIN, { requestId: rid(), name: 'Buyer Shipper', email: 'bs@example.invalid', dashboard: 'buying_shipping' }, { origin: ORIGIN });
  const again = await resendInvite(f.env, ADMIN, first.invite.id, { origin: ORIGIN });
  await rejects(checkInvite(f.env, { token: first.link.split('#')[1] }), 404);
  await acceptInvite(f.env, { token: again.link.split('#')[1], password: 'Gearbox-Orbit-58' });
  const id = f.identity.prepare('SELECT id FROM users WHERE email=?').get('bs@example.invalid').id;
  assert.deepEqual(f.ops.prepare('SELECT team FROM ops_team_members WHERE user_id=? ORDER BY team').all(id).map(r => r.team), ['buying', 'shipping']);
  assert.deepEqual(f.ops.prepare('SELECT department FROM ops_department_members WHERE user_id=?').all(id).map(r => r.department), ['buying']);
  const other = await createInvite(f.env, ADMIN, { requestId: rid(), name: 'Support Person', email: 'sup@example.invalid', dashboard: 'support' }, { origin: ORIGIN });
  assert.equal((await revokeInvite(f.env, ADMIN, other.invite.id)).invite.status, 'revoked');
  await rejects(acceptInvite(f.env, { token: other.link.split('#')[1], password: 'Gearbox-Orbit-58' }), 404);
  await rejects(createInvite(f.env, ADMIN, { requestId: rid(), name: 'Buyer Shipper', email: 'bs@example.invalid', dashboard: 'sales' }, { origin: ORIGIN }), 409, 'INVITE_EMAIL_EXISTS');
});

test('invoices come first: create, send, then record payments by method until paid', async t => {
  const f = fixture(t);
  await rejects(financeSummary(f.env, STAFF), 403, 'FINANCE_FORBIDDEN');
  f.ops.prepare("INSERT INTO ops_finance_members(user_id,updated_by,updated_at) VALUES(?,'fixture','now')").run(STAFF.id);
  const summary = await financeSummary(f.env, STAFF);
  assert.ok(PAYMENT_METHODS.length >= 15); assert.deepEqual(summary.methods.slice(0, 3).map(m => m.value), ['card_terminal', 'payment_link', 'paypal']);
  const { invoice } = await createInvoice(f.env, STAFF, { requestId: rid(), customerName: 'Sample Customer', customerEmail: 'buyer@example.invalid', orderRef: 'ORD-1', items: [{ description: 'Used engine', quantity: 1, unitCents: 150000 }], shippingCents: 24000, dueDate: '2026-12-30' });
  assert.equal(invoice.status, 'draft'); assert.equal(invoice.totalCents, 174000); assert.match(invoice.number, /^INV-\d{8}-[0-9A-F]{4}$/);
  const sent = await sendInvoice(f.env, STAFF, invoice.id, { requestId: rid() });
  assert.equal(sent.email.status, 'not_configured'); assert.equal(sent.invoice.status, 'draft', 'not marked sent until it is really sent');
  const manual = await sendInvoice(f.env, STAFF, invoice.id, { requestId: rid(), manual: true });
  assert.equal(manual.invoice.status, 'sent');
  await rejects(recordPayment(f.env, STAFF, invoice.id, { requestId: rid(), method: 'card_terminal', amountCents: 1000, reference: '4111 1111 1111 1111' }), 400, 'FINANCE_SENSITIVE_NUMBER');
  await rejects(recordPayment(f.env, STAFF, invoice.id, { requestId: rid(), method: 'zelle', amountCents: 999999 , reference: 'ZL-1' }), 409, 'FINANCE_OVERPAYMENT');
  const part = await recordPayment(f.env, STAFF, invoice.id, { requestId: rid(), method: 'zelle', amountCents: 74000, reference: 'ZL-778' });
  assert.equal(part.invoice.status, 'partial'); assert.equal(part.invoice.balanceCents, 100000);
  const paid = await recordPayment(f.env, STAFF, invoice.id, { requestId: rid(), method: 'check', amountCents: 100000, reference: 'Check 1042' });
  assert.equal(paid.invoice.status, 'paid'); assert.deepEqual(paid.invoice.payments.map(p => p.methodLabel), ['Zelle', 'Business or personal check']);
  await rejects(voidInvoice(f.env, STAFF, invoice.id, { requestId: rid(), reason: 'mistake' }), 409);
  assert.equal((await listInvoices(f.env, ADMIN, new URLSearchParams('status=paid'))).rows.length, 1);
  assert.match(invoiceEmail(paid.invoice), /Balance due: \$0\.00/);
  assert.match(invoiceEmail(invoice), /never send card numbers/);
});

test('email sends through Resend only with both secrets and is kept as a conversation per contact', async t => {
  assert.equal(emailConfigured({}), false);
  const calls = [], realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify({ id: 'msg_1' }), { status: 200 }); };
  t.after(() => { globalThis.fetch = realFetch; });
  const f = fixture(t, { RESEND_API_KEY: 're_fixture_key_value', CRM_EMAIL_FROM: 'Ops <ops@example.invalid>' });
  const out = await sendCrmEmail(f.env, STAFF, { requestId: rid(), to: 'buyer@example.invalid', subject: 'Your part', body: 'Hello\nIt shipped <today>.' });
  assert.equal(out.email.status, 'sent'); assert.equal(calls.length, 1); assert.equal(calls[0].url, 'https://api.resend.com/emails');
  const payload = JSON.parse(calls[0].init.body); assert.deepEqual(payload.to, ['buyer@example.invalid']); assert.match(payload.html, /&lt;today&gt;/); assert.equal(payload.reply_to, 'staff@example.invalid');
  const list = await listEmail(f.env, STAFF, new URLSearchParams('contact=buyer@example.invalid'));
  assert.equal(list.contacts[0].email, 'buyer@example.invalid'); assert.equal(list.rows[0].subject, 'Your part');
  assert.equal((await listEmail(f.env, { ...STAFF, id: 'someone-else' }, new URLSearchParams())).contacts.length, 0, 'staff see their own conversations');
  globalThis.fetch = async () => new Response('{}', { status: 500 });
  assert.equal((await sendEmail(f.env, { to: 'x@example.invalid', subject: 's', text: 't' })).status, 'failed');
});

test('the invitation page and its two public endpoints work without a session and keep the token out of requests', async t => {
  const { default: worker } = await import('../src/worker.js');
  const f = fixture(t);
  const page = await worker.fetch(new Request('https://portal.example.invalid/invite'), f.env, {});
  assert.equal(page.status, 200);
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /script-src 'nonce-[^']+'/); assert.doesNotMatch(csp, /unsafe-inline/);
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  const html = await page.text(); assert.match(html, /location\.hash/); assert.match(html, /history\.replaceState/);
  const made = await createInvite(f.env, ADMIN, { requestId: rid(), name: 'Sales Agent', email: 'sa@example.invalid', dashboard: 'sales' }, { origin: ORIGIN });
  const token = made.link.split('#')[1];
  const post = (path, data, origin = ORIGIN) => worker.fetch(new Request(ORIGIN + path, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(data) }), f.env, {});
  assert.equal((await post('/api/invites/check', { token }, 'https://evil.example.invalid')).status, 403);
  const check = await post('/api/invites/check', { token }); assert.equal(check.status, 200); assert.equal((await check.json()).dashboard, 'Sales agent');
  const weak = await post('/api/invites/accept', { token, password: 'aaaaaaaaaaaa' }); assert.equal(weak.status, 400); assert.equal((await weak.json()).code, 'INVITE_PASSWORD_INVALID');
  const ok = await post('/api/invites/accept', { token, password: 'Gearbox-Orbit-58' }); assert.equal(ok.status, 200);
  assert.equal(f.identity.prepare('SELECT role FROM users WHERE email=?').get('sa@example.invalid').role, 'sales');
  assert.equal((await post('/api/invites/accept', { token, password: 'Gearbox-Orbit-58' })).status, 404);
  const anon = await worker.fetch(new Request(ORIGIN + '/api/invites'), f.env, {}); assert.notEqual(anon.status, 200, 'the invite list needs a signed-in administrator'); assert.equal((await anon.json()).rows, undefined);
});

test('team activity shows every user, who is online, their counts and one feed, for admins and managers only', async t => {
  const { getTeamActivity } = await import('../src/team-activity.js');
  const f = fixture(t);
  f.ops.exec(readFileSync(new URL('../routing-schema.sql', import.meta.url), 'utf8'));
  f.env.READ = f.env.IDENTITY;
  const add = (id, name, role) => f.identity.prepare("INSERT INTO users(id,email,name,role,is_active) VALUES(?,?,?,?,1)").run(id, id + '@example.invalid', name, role);
  add('u-sales', 'Sam Sales', 'sales'); add('u-fin', 'Fay Finance', 'staff'); add('u-idle', 'Ida Idle', 'staff');
  const now = new Date().toISOString(), later = new Date(Date.now() + 60000).toISOString();
  f.ops.prepare("INSERT INTO ops_staff_presence(user_id,user_role,heartbeat_at,lease_expires_at) VALUES('u-sales','sales',?,?)").run(now, later);
  f.ops.prepare("INSERT INTO ops_team_members(user_id,team,is_manager,updated_by,updated_at) VALUES('u-sales','sales',0,'x',?)").run(now);
  f.ops.prepare("INSERT INTO ops_finance_members(user_id,updated_by,updated_at) VALUES('u-fin','x',?)").run(now);
  const ev = (actor, name, action) => f.ops.prepare("INSERT INTO events(id,actor_id,actor_name,actor_role,action,module,created_at) VALUES(?,?,?,?,?,'leads',?)").run(rid(), actor, name, 'sales', action, new Date().toISOString());
  ev('u-sales', 'Sam Sales', 'user_signed_in'); ev('u-sales', 'Sam Sales', 'record_opened'); ev('u-sales', 'Sam Sales', 'note_added'); ev('u-fin', 'Fay Finance', 'invoice_created');
  await rejects(getTeamActivity(f.env, STAFF, new URLSearchParams()), 403, 'ACTIVITY_FORBIDDEN');
  await rejects(getTeamActivity(f.env, ADMIN, new URLSearchParams('window=year')), 400);
  const view = await getTeamActivity(f.env, { ...ADMIN, role: 'manager' }, new URLSearchParams('window=today'));
  assert.equal(view.users.length, 3); assert.equal(view.users[0].id, 'u-sales'); assert.equal(view.users[0].online, true);
  assert.deepEqual(view.users[0].counts.signins, 1); assert.equal(view.users[0].counts.total, 3); assert.deepEqual(view.users[0].teams, ['sales']);
  assert.deepEqual(view.users.find(u => u.id === 'u-fin').teams, ['finance']);
  assert.equal(view.users.find(u => u.id === 'u-idle').counts.total, 0);
  assert.equal(view.totals.online, 1); assert.equal(view.totals.activeInWindow, 2); assert.equal(view.feed.length, 4);
  assert.equal(view.feed.find(e => e.action === 'invoice_created').label, 'Created an invoice');
  const one = await getTeamActivity(f.env, ADMIN, new URLSearchParams('window=7d&user=u-fin'));
  assert.deepEqual(one.feed.map(e => e.actorId), ['u-fin']);
});
