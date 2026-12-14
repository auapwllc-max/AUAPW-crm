import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { classifyMessage, checkReply, fixedReply, justcallSignature, verifyJustCall, justcallWebhook, agentVoiceContext, saveAgentBackupSettings, saveAgentCover, getAgentBackup, markFollowedUp, previewReply, skipEmail, runAgentBackupEmail, isAway, covered, WEBHOOK_PATH } from '../src/agent-backup.js';
import { gmailConnectStart, gmailConnectFinish, GMAIL_SCOPES, b64url } from '../src/comms.js';

// Synthetic people, numbers and addresses only. Nothing here reaches a real customer.
const ADMIN = { id: 'ab-admin', name: 'Synthetic Owner', role: 'admin', is_active: 1, email: 'owner@example.invalid' };
const MANAGER = { id: 'ab-manager', name: 'Synthetic Manager', role: 'manager', is_active: 1, email: 'manager@example.invalid' };
const AGENT = { id: 'ab-agent', name: 'Maya Synthetic', role: 'sales', is_active: 1, email: 'maya@example.invalid' };
const OTHER = { id: 'ab-other', name: 'Omar Synthetic', role: 'sales', is_active: 1, email: 'omar@example.invalid' };
const LINE = '+15555550100', OTHER_LINE = '+15555550199', CUSTOMER = '+15555550123';
const SECRETS = { JUSTCALL_API_KEY: 'jc-key-synthetic', JUSTCALL_API_SECRET: 'jc-secret-synthetic', GOOGLE_CLIENT_ID: 'synthetic-client-id.apps.example', GOOGLE_CLIENT_SECRET: 'synthetic-client-secret-value', AGENT_VOICE_TOKEN: 'v'.repeat(40) };
const NOW = Date.parse('2026-12-14T15:00:00Z');

function wrap(database) {
  return {
    prepare(query) { const bound = (params = []) => ({ bind: (...next) => bound(next), async first() { return database.prepare(query).get(...params) || null; }, async all() { return { results: database.prepare(query).all(...params) }; }, async run() { return { meta: { changes: database.prepare(query).run(...params).changes } }; }, _run() { return { meta: { changes: database.prepare(query).run(...params).changes } }; } }); return bound(); },
    async batch(statements) { database.exec('BEGIN IMMEDIATE'); try { const r = statements.map(s => s._run()); database.exec('COMMIT'); return r; } catch (e) { database.exec('ROLLBACK'); throw e; } },
  };
}
function fixture(t, { aiText = 'Thanks! What is the year, make and model, and your ZIP code? Maya will confirm price and availability.' } = {}) {
  const ops = new DatabaseSync(':memory:'), read = new DatabaseSync(':memory:');
  t.after(() => { ops.close(); read.close(); });
  for (const file of ['schema.sql', 'crm-schema.sql', 'comms-schema.sql', 'routing-schema.sql', 'agent-backup-schema.sql']) ops.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  read.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,name TEXT,email TEXT,phone TEXT,role TEXT,is_active INTEGER);
    CREATE TABLE parts_requests(id TEXT,name TEXT,email TEXT,phone TEXT,make TEXT,model TEXT,year TEXT,part_type TEXT,part_description TEXT,status TEXT,zip TEXT,vin TEXT,created_at TEXT);
    CREATE TABLE orders(id TEXT,customer_name TEXT,email TEXT,phone TEXT,status TEXT,payment_status TEXT,shipped_at TEXT,delivered_at TEXT,ship_line1 TEXT,tracking_number TEXT,created_at TEXT);`);
  for (const u of [ADMIN, MANAGER, AGENT, OTHER]) read.prepare('INSERT INTO users VALUES(?,?,?,?,?,?)').run(u.id, u.name, u.email, u.id === OTHER.id ? '555-555-0188' : null, u.role, 1);
  read.prepare('INSERT INTO parts_requests VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run('r1', 'Jordan Customer', 'jordan@example.invalid', '(555) 555-0123', 'Honda', 'Accord', '2014', 'transmission', '', 'new', '90210', '1HGCM82633A004352', '2026-12-10T10:00:00Z');
  read.prepare('INSERT INTO orders VALUES(?,?,?,?,?,?,?,?,?,?,?)').run('o1', 'Jordan Customer', 'jordan@example.invalid', '555-555-0123', 'paid', 'paid', '2026-12-12T10:00:00Z', null, '1 Synthetic Street', '1Z999', '2026-12-11T10:00:00Z');
  const aiCalls = [];
  const env = { OPS: wrap(ops), READ: wrap(read), ...SECRETS, AI: { async run(model, input) { aiCalls.push(input); return { response: typeof aiText === 'function' ? aiText(input) : aiText }; } } };
  return { ops, read, env, aiCalls };
}
function fakeFetch(t, routes = []) {
  const calls = [], original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => { const u = String(url); calls.push({ url: u, init }); for (const [match, reply] of routes) if (match(u, init)) { const r = await reply(u, init); return new Response(JSON.stringify(r.body ?? {}), { status: r.status || 200, headers: { 'content-type': 'application/json' } }); } return new Response('{"data":[]}', { status: 200, headers: { 'content-type': 'application/json' } }); };
  t.after(() => { globalThis.fetch = original; });
  return calls;
}
const sentTexts = calls => calls.filter(c => c.url.endsWith('/texts/new')).map(c => JSON.parse(c.init.body));
async function present(ops, user, available, now = NOW) {
  ops.prepare('INSERT OR REPLACE INTO ops_staff_presence(user_id,user_role,heartbeat_at,lease_expires_at) VALUES(?,?,?,?)').run(user.id, user.role, new Date(now).toISOString(), new Date(now + 300e3).toISOString());
  ops.prepare("INSERT OR REPLACE INTO ops_work_availability(user_id,user_role,available,revision,last_request_id,heartbeat_at,lease_expires_at,updated_at) VALUES(?,?,?,1,'r',?,?,?)").run(user.id, user.role, available ? 1 : 0, new Date(now).toISOString(), new Date(now + 300e3).toISOString(), new Date(now).toISOString());
}
async function turnOn(env, cover = 'away', line = LINE) {
  await saveAgentBackupSettings(env, ADMIN, { enabled: true });
  await saveAgentCover(env, ADMIN, { userId: AGENT.id, cover, line });
}
async function signedRequest(payload, { secret = SECRETS.JUSTCALL_API_SECRET, ts = String(Math.floor(NOW / 1000)), tamper = false } = {}) {
  const sig = await justcallSignature(secret, payload.webhook_url, payload.type, ts);
  return new Request('https://crm.example.invalid' + WEBHOOK_PATH, { method: 'POST', headers: { 'content-type': 'application/json', 'x-justcall-signature': tamper ? sig.replace(/^./, c => (c === 'a' ? 'b' : 'a')) : sig, 'x-justcall-signature-version': 'v1', 'x-justcall-request-timestamp': ts }, body: JSON.stringify(payload) });
}
const textEvent = (id, body, extra = {}) => ({ type: 'sms.received', webhook_url: 'https://crm.example.invalid' + WEBHOOK_PATH, request_id: 'req-' + id, data: { id, contact_number: '15555550123', justcall_number: '15555550100', direction: 'Incoming', sms_info: { body }, ...extra } });
const events = ops => ops.prepare('SELECT * FROM ops_agent_backup_events ORDER BY created_at,rowid').all();

test('customer messages are sorted before any AI runs', () => {
  assert.equal(classifyMessage('STOP').kind, 'stop');
  assert.equal(classifyMessage('my card is 4111 1111 1111 1111').kind, 'sensitive');
  assert.equal(classifyMessage('here is my SSN').kind, 'sensitive');
  assert.equal(classifyMessage('I want a refund now').kind, 'person');
  assert.equal(classifyMessage('can I talk to a real person').kind, 'person');
  const ai = classifyMessage('Are you a bot? need an engine for a 2012 F-150');
  assert.equal(ai.kind, 'ai'); assert.equal(ai.asksIfAi, true);
  assert.equal(classifyMessage('do you have a 4L60E').asksIfAi, false);
});

test('an AI reply that breaks a rule never goes out', () => {
  const base = { agentName: 'Maya Synthetic', agentLine: LINE, agentEmail: 'maya@example.invalid' };
  assert.equal(checkReply(null, 'That engine is $1,200 shipped.', base).problem, 'gave a price');
  assert.equal(checkReply(null, 'Please text me your card number and CVV.', base).problem, 'asked for payment or ID details');
  assert.equal(checkReply(null, "I'm a real person, don't worry.", base).problem, 'claimed to be human');
  assert.equal(checkReply(null, 'We guarantee it ships today.', base).problem, 'made a promise');
  assert.equal(checkReply(null, 'Look at https://example.com/parts', base).problem, 'outside link');
  assert.equal(checkReply(null, 'Call 555-555-0177 instead.', base).problem, 'other phone number');
  assert.equal(checkReply(null, 'Email sales@example.invalid', base).problem, 'other email address');
  assert.equal(checkReply(null, 'Our site is https://auapw.com/engines and Maya is at 555-555-0100.', base).ok, true);
  const disclosed = checkReply(null, 'Hi there! What year is the truck?', { ...base, mustDisclose: true });
  assert.match(disclosed.text, /^Hi, this is Maya's AI assistant at AUAPW\. What year/);
  assert.ok(checkReply(null, 'a. '.repeat(400), base).text.length <= 480);
  assert.match(fixedReply('sensitive', 'Maya Synthetic'), /don't send card numbers/);
  assert.match(fixedReply('missed', 'Maya Synthetic'), /^Hi, this is Maya's AI assistant at AUAPW\. Sorry we missed your call/);
});

test('away means not available for work or not signed in', () => {
  const soon = new Date(NOW + 60e3).toISOString(), gone = new Date(NOW - 60e3).toISOString();
  assert.equal(isAway({ available: true, availabilityKnown: true, presenceUntil: soon }, NOW), false);
  assert.equal(isAway({ available: false, availabilityKnown: true, presenceUntil: soon }, NOW), true);
  assert.equal(isAway({ available: true, availabilityKnown: true, presenceUntil: gone }, NOW), true);
  assert.equal(isAway({ availabilityKnown: false, presenceUntil: soon }, NOW), false);
  assert.equal(covered({ cover: 'always', active: true, presenceUntil: soon, available: true, availabilityKnown: true }, NOW), true);
  assert.equal(covered({ cover: 'off', active: true }, NOW), false);
});

test('JustCall webhooks are accepted only with a valid, recent signature', async t => {
  const { env } = fixture(t), payload = textEvent(1, 'hi');
  const headers = req => req.headers;
  assert.equal(await verifyJustCall(env, headers(await signedRequest(payload)), payload, NOW), true);
  assert.equal(await verifyJustCall(env, headers(await signedRequest(payload, { tamper: true })), payload, NOW), false);
  assert.equal(await verifyJustCall(env, headers(await signedRequest(payload, { secret: 'wrong-secret' })), payload, NOW), false);
  assert.equal(await verifyJustCall(env, headers(await signedRequest(payload, { ts: String(Math.floor(NOW / 1000) - 3600) })), payload, NOW), false);
  const calls = fakeFetch(t);
  const response = await justcallWebhook(await signedRequest(payload, { tamper: true }), env, null, { now: NOW });
  assert.equal(response.status, 401); assert.equal(calls.length, 0); assert.equal((await justcallWebhook(new Request('https://x.invalid/', { method: 'GET' }), env, null)).status, 405);
});

test('nothing is answered while the company switch is off', async t => {
  const { env, ops, aiCalls } = fixture(t), calls = fakeFetch(t);
  await saveAgentCover(env, ADMIN, { userId: AGENT.id, cover: 'always', line: LINE });
  assert.equal((await justcallWebhook(await signedRequest(textEvent(10, 'need a transmission')), env, null, { now: NOW })).status, 200);
  assert.equal(sentTexts(calls).length, 0); assert.equal(aiCalls.length, 0);
  assert.equal(events(ops)[0].reason, 'AI backup for texts is switched off');
});

test('when the agent is away the AI answers from the agent\'s own line, once per delivery', async t => {
  const { env, ops, aiCalls } = fixture(t), calls = fakeFetch(t);
  await turnOn(env);
  await present(ops, AGENT, false);
  const request = textEvent(11, 'Do you have a transmission for my car?');
  await justcallWebhook(await signedRequest(request), env, null, { now: NOW });
  await justcallWebhook(await signedRequest(request), env, null, { now: NOW }); // JustCall can deliver twice
  const texts = sentTexts(calls);
  assert.equal(texts.length, 1);
  assert.deepEqual([texts[0].justcall_number, texts[0].contact_number], [LINE, CUSTOMER]);
  assert.match(texts[0].body, /^Hi, this is Maya's AI assistant at AUAPW\./);
  const facts = JSON.parse(aiCalls[0].messages[1].content);
  assert.equal(facts.customerRecord.firstName, 'Jordan');
  assert.equal(facts.customerRecord.vehicle, '2014 Honda Accord');
  assert.equal(facts.customerRecord.orderStatus, 'shipped');
  assert.doesNotMatch(JSON.stringify(facts), /Synthetic Street|1Z999|1HGCM|90210/);
  const [row] = events(ops);
  assert.deepEqual([row.outcome, row.needs_follow_up, row.contact_last4], ['replied', 1, '0123']);
  assert.ok(!JSON.stringify(row).includes('Do you have a transmission'));
});

test('when the agent is available, texts are left for the agent', async t => {
  const { env, ops } = fixture(t), calls = fakeFetch(t);
  await turnOn(env);
  await present(ops, AGENT, true);
  await justcallWebhook(await signedRequest(textEvent(12, 'hello')), env, null, { now: NOW });
  assert.equal(sentTexts(calls).length, 0);
  assert.equal(events(ops)[0].reason, 'agent is available');
});

test('STOP is honoured and card numbers get a safe answer without the AI', async t => {
  const { env, ops, aiCalls } = fixture(t), calls = fakeFetch(t);
  await turnOn(env, 'always');
  await justcallWebhook(await signedRequest(textEvent(13, 'my card is 4111 1111 1111 1111 exp 12/29')), env, null, { now: NOW });
  assert.equal(aiCalls.length, 0);
  assert.match(sentTexts(calls)[0].body, /don't send card numbers/);
  assert.doesNotMatch(JSON.stringify(events(ops)), /4111/);
  await justcallWebhook(await signedRequest(textEvent(14, 'STOP')), env, null, { now: NOW });
  await justcallWebhook(await signedRequest(textEvent(15, 'actually one more question')), env, null, { now: NOW });
  assert.equal(sentTexts(calls).length, 1);
  assert.equal(events(ops).at(-1).reason, 'customer opted out of texts');
});

test('a rule-breaking AI answer is replaced by a safe one, and replies stop at the limit', async t => {
  const { env, ops } = fixture(t, { aiText: 'Sure, that transmission is $950 and ships today!' }), calls = fakeFetch(t);
  await turnOn(env, 'always');
  await saveAgentBackupSettings(env, ADMIN, { maxRepliesPerConversation: 2 });
  for (const id of [20, 21, 22]) await justcallWebhook(await signedRequest(textEvent(id, 'price for a transmission?')), env, null, { now: NOW });
  const texts = sentTexts(calls);
  assert.equal(texts.length, 2);
  assert.doesNotMatch(texts.map(x => x.body).join(' '), /\$950|ships today/);
  assert.match(texts[0].body, /will get back to you as soon as possible/);
  assert.match(events(ops)[0].reason, /safe reply sent \(gave a price\)/);
  assert.equal(events(ops)[2].reason, 'reply limit for this conversation reached, waiting for the agent');
});

test('a missed call is texted back once, even when the agent is marked available', async t => {
  const { env, ops } = fixture(t), calls = fakeFetch(t);
  await turnOn(env);
  await present(ops, AGENT, true);
  const missed = id => ({ type: 'call.missed', webhook_url: 'https://crm.example.invalid' + WEBHOOK_PATH, data: { id, contact_number: '15555550123', justcall_number: '15555550100', call_info: { direction: 'Incoming', type: 'missed' } } });
  await justcallWebhook(await signedRequest(missed(30)), env, null, { now: NOW });
  await justcallWebhook(await signedRequest(missed(31)), env, null, { now: NOW });
  const texts = sentTexts(calls);
  assert.equal(texts.length, 1);
  assert.match(texts[0].body, /Sorry we missed your call\. Maya will call you back/);
  assert.equal(events(ops)[1].reason, 'already texted this caller recently');
});

test('the AI Voice Agent lookup needs the token and gives only first name, vehicle and plain status', async t => {
  const { env } = fixture(t);
  await turnOn(env);
  const { agents } = await getAgentBackup(env, ADMIN, 'https://crm.example.invalid', NOW);
  const key = agents.find(a => a.id === AGENT.id).voiceKey;
  assert.match(key, /^[a-f0-9]{24}$/);
  const url = `https://crm.example.invalid/voice/agent-backup?agent=${key}&phone=%2B15555550123`;
  assert.equal((await agentVoiceContext(new Request(url), env, { now: NOW })).status, 401);
  const answer = await (await agentVoiceContext(new Request(url, { headers: { authorization: 'Bearer ' + SECRETS.AGENT_VOICE_TOKEN } }), env, { now: NOW })).json();
  assert.equal(answer.active, true);
  assert.match(answer.greeting, /This is Maya's AI assistant/);
  assert.deepEqual(answer.customer, { firstName: 'Jordan', vehicle: '2014 Honda Accord', part: 'transmission', requestStatus: 'new', orderStatus: 'shipped' });
  assert.doesNotMatch(JSON.stringify(answer), /Synthetic Street|1Z999|1HGCM|90210|jordan@/);
});

test('only admins change the switch and cover; agents see only their own customers', async t => {
  const { env, ops } = fixture(t);
  fakeFetch(t);
  await assert.rejects(saveAgentBackupSettings(env, AGENT, { enabled: true }), e => e.status === 403);
  await assert.rejects(saveAgentBackupSettings(env, MANAGER, { enabled: true }), e => e.status === 403);
  await assert.rejects(saveAgentCover(env, MANAGER, { userId: AGENT.id, cover: 'always' }), e => e.status === 403);
  await turnOn(env, 'always');
  await assert.rejects(saveAgentCover(env, ADMIN, { userId: OTHER.id, cover: 'away', line: LINE }), e => e.code === 'AGENT_BACKUP_LINE_TAKEN');
  await saveAgentCover(env, ADMIN, { userId: OTHER.id, cover: 'always', line: OTHER_LINE });
  await justcallWebhook(await signedRequest(textEvent(40, 'hello')), env, null, { now: NOW });
  await justcallWebhook(await signedRequest({ ...textEvent(41, 'hello'), data: { ...textEvent(41, 'hello').data, contact_number: '15555550124', justcall_number: '15555550199' } }), env, null, { now: NOW });
  const mine = await getAgentBackup(env, AGENT, 'https://crm.example.invalid', NOW);
  assert.equal(mine.setup, null); assert.equal(mine.agents.length, 1); assert.equal(mine.events.length, 1);
  assert.equal(mine.agents[0].voiceKey, ''); assert.match(mine.agents[0].line, /^•••0100$/);
  const other = events(ops).find(e => e.agent_id === OTHER.id);
  await assert.rejects(markFollowedUp(env, AGENT, { eventId: other.id }), e => e.status === 403);
  await markFollowedUp(env, AGENT, { eventId: mine.events[0].id });
  assert.equal((await getAgentBackup(env, AGENT, 'https://crm.example.invalid', NOW)).today.toFollowUp, 0);
  const team = await getAgentBackup(env, ADMIN, 'https://crm.example.invalid', NOW);
  assert.equal(team.events.length, 2); assert.equal(team.setup.webhookUrl, 'https://crm.example.invalid' + WEBHOOK_PATH);
});

test('the try-it box shows a reply and sends nothing', async t => {
  const { env } = fixture(t), calls = fakeFetch(t);
  await assert.rejects(previewReply(env, AGENT, { message: 'hi' }), e => e.status === 403);
  const sms = await previewReply(env, MANAGER, { userId: AGENT.id, channel: 'sms', message: 'need an engine for a 2012 F-150' });
  assert.equal(sms.sent, false); assert.match(sms.reply, /AI assistant/);
  const mail = await previewReply(env, MANAGER, { userId: AGENT.id, channel: 'email', message: 'need an engine' });
  assert.match(mail.reply, /Maya's AI assistant at AUAPW\n\(I'm an AI replying while Maya is away/);
  assert.equal(calls.filter(c => c.url.includes('/texts/new') || c.url.includes('/messages/send')).length, 0);
});

test('company, automatic and newsletter mail is never answered', () => {
  const agent = { gmail: 'maya@auapwparts.example', loginEmail: 'maya@example.invalid' };
  const mail = (from, extra = []) => ({ headers: [{ name: 'From', value: from }, ...extra] });
  assert.equal(skipEmail(mail('Jordan <jordan@example.invalid>'), agent), '');
  assert.equal(skipEmail(mail('boss@auapw.com'), agent), 'from the company');
  assert.equal(skipEmail(mail('colleague@auapwparts.example'), agent), 'from the company');
  assert.equal(skipEmail(mail('no-reply@shop.example'), agent), 'automatic sender');
  assert.equal(skipEmail(mail('news@shop.example', [{ name: 'List-Unsubscribe', value: '<mailto:x@shop.example>' }]), agent), 'newsletter or automatic mail');
  assert.equal(skipEmail(mail('x@gmail.com'), { gmail: 'maya@gmail.com', loginEmail: '' }), '');
});

test('new customer email to an away agent is answered in the same Gmail thread, with the AI signature', async t => {
  const { env, ops } = fixture(t);
  await turnOn(env, 'always');
  const started = await gmailConnectStart(env, AGENT, 'https://crm.example.invalid'), state = new URL(started.url).searchParams.get('state');
  const recent = String(NOW + 60e3), old = String(NOW - 6 * 3600e3);
  const message = (id, from, at, subject = 'Engine for my truck') => ({ id, threadId: 'thread-' + id, internalDate: at, payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: from }, { name: 'Subject', value: subject }, { name: 'Message-ID', value: `<${id}@mail.example>` }], body: { data: b64url(new TextEncoder().encode('Hello, I need an engine for a 2012 F-150.')) } } });
  const box = { m1aaaaaa: message('m1aaaaaa', 'Jordan <jordan@example.invalid>', recent), m2aaaaaa: message('m2aaaaaa', 'boss@auapw.com', recent), m3aaaaaa: message('m3aaaaaa', 'old@example.invalid', old) };
  const calls = fakeFetch(t, [
    [u => u === 'https://oauth2.googleapis.com/token', () => ({ body: { access_token: 'at-1', refresh_token: 'rt-1', scope: GMAIL_SCOPES.join(' ') } })],
    [u => u.endsWith('/users/me/profile'), () => ({ body: { emailAddress: 'maya.synthetic@gmail.com' } })],
    [u => u.includes('/messages?'), () => ({ body: { messages: Object.keys(box).map(id => ({ id })) } })],
    [u => /\/messages\/m\d/.test(u), u => ({ body: box[u.match(/messages\/(m\d\w+)/)[1]] })],
    [u => u.endsWith('/messages/send'), () => ({ body: { id: 'sent-1', threadId: 'thread-m1aaaaaa' } })],
  ]);
  assert.equal((await gmailConnectFinish(env, { origin: 'https://crm.example.invalid', code: 'c', state, nonce: started.nonce })).ok, true);
  ops.prepare("UPDATE ops_agent_backup_agents SET updated_at=? WHERE user_id=?").run(new Date(NOW - 10 * 3600e3).toISOString(), AGENT.id);
  const result = await runAgentBackupEmail(env, { now: NOW });
  assert.equal(result.replied, 1);
  const sends = calls.filter(c => c.url.endsWith('/messages/send'));
  assert.equal(sends.length, 1);
  const sent = JSON.parse(sends[0].init.body), mime = Buffer.from(sent.raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  assert.equal(sent.threadId, 'thread-m1aaaaaa');
  assert.match(mime, /To: jordan@example\.invalid/); assert.match(mime, /Subject: Re: Engine for my truck/); assert.match(mime, /In-Reply-To: <m1aaaaaa@mail\.example>/);
  const body = Buffer.from(mime.split('\r\n\r\n').at(-1).replace(/\r\n/g, ''), 'base64').toString('utf8');
  assert.match(body, /Maya's AI assistant at AUAPW/);
  assert.equal(events(ops).find(e => e.channel === 'email' && e.reason === 'from the company') !== undefined, true);
  assert.equal(await runAgentBackupEmail(env, { now: NOW }).then(r => r.replied), 0);
});

test('the phone number on an agent\'s account links texts to them when no JustCall line is set', async t => {
  const { env, ops } = fixture(t), calls = fakeFetch(t);
  await saveAgentBackupSettings(env, ADMIN, { enabled: true });
  await saveAgentCover(env, ADMIN, { userId: OTHER.id, cover: 'always' });
  const team = await getAgentBackup(env, ADMIN, 'https://crm.example.invalid', NOW);
  assert.deepEqual(team.agents.filter(a => a.id === OTHER.id).map(a => [a.line, a.lineSource]), [['+15555550188', 'account']]);
  await justcallWebhook(await signedRequest({ ...textEvent(50, 'hello'), data: { ...textEvent(50, 'hello').data, justcall_number: '15555550188' } }), env, null, { now: NOW });
  assert.equal(sentTexts(calls)[0].justcall_number, '+15555550188');
  assert.equal(events(ops)[0].agent_id, OTHER.id);
});
