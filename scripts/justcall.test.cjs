const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { createHmac } = require('node:crypto')
const ts = require('typescript')
function load(path, dependencies = {}) {
  const module = { exports: {} }
  const output = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  new Function('require', 'module', 'exports', output)(name => name in dependencies ? dependencies[name] : require(name), module, module.exports)
  return module.exports
}
const hook = load('lib/justcall-webhook.ts')
const api = load('lib/justcall-api.ts')
const secret = 'test-secret'
const headersFor = (url, type, ts = '1700000000', sig) => new Map([
  ['x-justcall-signature', sig ?? createHmac('sha256', secret).update(`${secret}|${encodeURIComponent(url)}|${type}|${ts}`).digest('hex')],
  ['x-justcall-signature-version', 'v1'], ['x-justcall-request-timestamp', ts],
])
const asHeaders = map => ({ get: name => map.get(name) ?? null })
const url = 'https://example.com/api/webhooks/justcall'
const NOW = { nowMs: 1700000100000 }
const verify = (secretValue, headers, envelope, options) => hook.verifyWebhookSignature(secretValue, headers, envelope, { ...NOW, ...options })

test('accepts the documented signature and rejects every tampered part', () => {
  const env = { webhook_url: url, type: 'call.completed' }
  assert.equal(verify(secret, asHeaders(headersFor(url, 'call.completed')), env), true)
  assert.equal(verify('wrong', asHeaders(headersFor(url, 'call.completed')), env), false)
  assert.equal(verify(secret, asHeaders(headersFor(url, 'call.completed')), { ...env, type: 'call.missed' }, NOW), false)
  assert.equal(verify(secret, asHeaders(headersFor(url, 'call.completed')), { ...env, webhook_url: url + '/x' }), false)
  assert.equal(verify(secret, asHeaders(headersFor(url, 'call.completed', '1700000001', headersFor(url, 'call.completed').get('x-justcall-signature'))), env), false)
  assert.equal(verify(secret, asHeaders(headersFor(url, 'call.completed', '1700000000', 'abc')), env), false)
  assert.equal(verify('', asHeaders(headersFor(url, 'call.completed')), env), false)
  assert.equal(verify(undefined, asHeaders(headersFor(url, 'call.completed')), env), false)
  const v2 = headersFor(url, 'call.completed'); v2.set('x-justcall-signature-version', 'v2')
  assert.equal(verify(secret, asHeaders(v2), env), false)
})

test('normalizes a completed call with AI data and matches phones on the last ten digits', () => {
  const env = hook.parseEnvelope(JSON.stringify({ request_id: 'r1', webhook_url: url, type: 'jc.call_ai_generated', data: {
    id: 1786326578, call_sid: 'CA1', contact_number: '+1 (681) 381-0000', contact_name: 'Jane', justcall_number: '12135660000', agent_id: 27, agent_name: 'John',
    call_date: '2024-01-18', call_time: '07:27:57', call_info: { direction: 'Incoming', type: 'answered', disposition: '', notes: ' n ', recording: 'https://r/x.mp3' },
    call_duration: { total_duration: 95 }, justcall_ai: { call_summary: 'Wants a 2012 Civic engine', customer_sentiment: 'positive', call_score: 0, call_transcription: [{ sentence: 'hi' }] },
  } }))
  const result = hook.normalizeEvent(env)
  assert.equal(result.kind, 'call')
  const call = result.call
  assert.equal(call.callId, '1786326578'); assert.equal(call.phoneKey, '6813810000'); assert.equal(call.startedAt, '2024-01-18T07:27:57.000Z')
  assert.equal(call.disposition, null); assert.equal(call.notes, 'n'); assert.equal(call.durationSeconds, 95)
  assert.equal(call.aiSummary, 'Wants a 2012 Civic engine'); assert.equal(call.aiScore, null); assert.equal(call.liveState, null); assert.equal(call.transcript.length, 1)
  assert.equal(hook.phoneKey('555-0101'), '5550101')
})

test('maps live call states and ignores unusable or unsupported events', () => {
  const state = type => hook.normalizeEvent({ request_id: 'r', webhook_url: url, type, data: { id: 5 } }).call?.liveState
  assert.equal(state('call.incoming'), 'ringing'); assert.equal(state('call.answered'), 'in_progress')
  assert.equal(state('call.completed'), 'ended'); assert.equal(state('call.missed'), 'ended'); assert.equal(state('call.updated'), null)
  assert.equal(hook.normalizeEvent({ request_id: 'r', webhook_url: url, type: 'call.completed', data: {} }).kind, 'ignored')
  assert.equal(hook.normalizeEvent({ request_id: 'r', webhook_url: url, type: 'call.ai_voice_agent', data: { id: 5 } }).kind, 'ignored')
  assert.equal(hook.normalizeEvent({ request_id: 'r', webhook_url: url, type: 'something.else', data: { id: 5 } }).kind, 'ignored')
  assert.equal(hook.parseEnvelope('not json'), null); assert.equal(hook.parseEnvelope('{"type":"x"}'), null)
})

test('normalizes SMS and MMS events', () => {
  const sms = hook.normalizeEvent({ request_id: 'r', webhook_url: url, type: 'sms.received', data: { id: 9, contact_number: '16625550123', direction: 'Incoming', delivery_status: 'received', sms_date: '2024-02-23', sms_time: '09:30:58', sms_info: { body: 'Is it in stock?', is_mms: 'no', mms: [] } } })
  assert.equal(sms.kind, 'message'); assert.equal(sms.message.body, 'Is it in stock?'); assert.equal(sms.message.isMms, false); assert.equal(sms.message.medium, 'sms')
  const mms = hook.normalizeEvent({ request_id: 'r', webhook_url: url, type: 'sms.sent', data: { id: 10, sms_info: { body: '', is_mms: 'yes', mms: [{ media_url: 'https://m/1.jpg' }] } } })
  assert.equal(mms.message.isMms, true); assert.deepEqual(mms.message.mediaUrls, ['https://m/1.jpg'])
})

test('send SMS posts the documented body with credentials and hides provider errors', async () => {
  const seen = []
  const ok = async (u, init) => { seen.push({ u, init }); return { ok: true, status: 200, json: async () => ({ id: 77 }) } }
  const input = api.sendSmsSchema.parse({ action: 'send_sms', contactNumber: '+16625550123', justcallNumber: '+12135550199', body: 'Hello' })
  const result = await api.sendSms(input, { env: { JUSTCALL_API_KEY: 'k', JUSTCALL_API_SECRET: 's' }, fetcher: ok })
  assert.equal(result.id, '77'); assert.equal(seen[0].u, 'https://api.justcall.io/v2.1/texts/new'); assert.equal(seen[0].init.headers.Authorization, 'k:s'); assert.equal(seen[0].init.redirect, 'error')
  assert.deepEqual(JSON.parse(seen[0].init.body), { justcall_number: '+12135550199', contact_number: '+16625550123', body: 'Hello', restrict_once: 'No' })
  const bad = async () => ({ ok: false, status: 401, json: async () => ({ message: 'secret leaked text' }) })
  await assert.rejects(() => api.sendSms(input, { env: { JUSTCALL_API_KEY: 'k', JUSTCALL_API_SECRET: 's' }, fetcher: bad }), error => error.status === 502 && !/leaked/.test(error.message))
  await assert.rejects(() => api.sendSms(input, { env: {}, fetcher: ok }), error => error.status === 503)
  assert.equal(api.sendSmsSchema.safeParse({ action: 'send_sms', contactNumber: '5550101', justcallNumber: '+12135550199', body: 'x' }).success, false)
  assert.equal(api.sendSmsSchema.safeParse({ action: 'send_sms', contactNumber: '+16625550123', justcallNumber: '+12135550199', body: 'x'.repeat(1601) }).success, false)
})

test('webhook storage commits delivery and data together and skips duplicates', async () => {
  const log = []
  let seenIds = new Set()
  const client = { query: async (sql, params) => {
    log.push(sql.split(' ')[0]); if (sql.startsWith('INSERT INTO public.justcall_webhook_events')) return { rows: seenIds.has(params[0]) ? [] : (seenIds.add(params[0]), [{ request_id: params[0] }]) }
    return { rows: [] } } }
  const store = load('lib/justcall-store.ts', { 'server-only': {}, '@/lib/db': { pool: {} }, '@/lib/justcall-webhook': hook })
  const envelope = { request_id: 'abc', webhook_url: url, type: 'call.completed', data: { id: 5, call_info: {} } }
  assert.equal(await store.storeWebhookEvent(envelope, client), 'stored')
  assert.deepEqual(log, ['BEGIN', 'INSERT', 'INSERT', 'COMMIT'])
  log.length = 0
  assert.equal(await store.storeWebhookEvent(envelope, client), 'duplicate')
  assert.deepEqual(log, ['BEGIN', 'INSERT', 'ROLLBACK'])
  log.length = 0
  const failing = { query: async sql => { log.push(sql.split(' ')[0]); if (sql.includes('justcall_calls')) throw new Error('db down'); return sql.startsWith('INSERT') ? { rows: [{ request_id: 'x' }] } : { rows: [] } } }
  await assert.rejects(() => store.storeWebhookEvent({ ...envelope, request_id: 'new' }, failing), /db down/)
  assert.equal(log.at(-1), 'ROLLBACK')
})

test('rejects stale or unreadable timestamps even with a valid signature, and understands every documented form', () => {
  const env = { webhook_url: url, type: 'call.completed' }
  const at = ts => asHeaders(headersFor(url, 'call.completed', ts))
  assert.equal(verify(secret, at('1700000000'), env), true)
  assert.equal(verify(secret, at('1700000000000'), env), true)
  assert.equal(verify(secret, at('2023-11-14 22:13:20'), env), true)
  assert.equal(verify(secret, at('2023-11-14T22:13:20Z'), env), true)
  assert.equal(verify(secret, at('1600000000'), env), false)
  assert.equal(verify(secret, at('1800000000'), env), false)
  assert.equal(verify(secret, at('not-a-time'), env), false)
  assert.equal(verify(secret, at('1700000000'), env, { maxAgeSeconds: 10 }), false)
  assert.equal(verify(secret, at('1700000000'), env, { maxAgeSeconds: 600 }), true)
})

test('live events with a null id are kept under call_sid and reconciled when the numeric id arrives', async () => {
  const incoming = hook.normalizeEvent({ request_id: 'a', webhook_url: url, type: 'call.incoming', data: { id: null, call_sid: 'CA77', contact_number: '16625550123', call_info: { direction: 'Incoming' } } })
  assert.equal(incoming.kind, 'call'); assert.equal(incoming.call.callId, 'sid:CA77'); assert.equal(incoming.call.numericId, null); assert.equal(incoming.call.liveState, 'ringing')
  assert.equal(hook.normalizeEvent({ request_id: 'a', webhook_url: url, type: 'call.answered', data: { id: null, call_sid: 'CA77' } }).call.liveState, 'in_progress')
  const store = load('lib/justcall-store.ts', { 'server-only': {}, '@/lib/db': { pool: {} }, '@/lib/justcall-webhook': hook })
  const run = async (type, data, existing) => {
    const sql = []
    const client = { query: async (text, params) => {
      sql.push({ text, params })
      if (text.includes('INSERT INTO public.justcall_webhook_events')) return { rows: [{ request_id: 'x' }] }
      if (text.includes('SELECT call_id FROM public.justcall_calls')) return { rows: existing ? [{ call_id: existing }] : [] }
      return { rows: [] } } }
    await store.storeWebhookEvent({ request_id: `r-${type}`, webhook_url: url, type, data }, client)
    return sql
  }
  const done = await run('call.completed', { id: 99, call_sid: 'CA77', call_info: {} }, 'sid:CA77')
  const rename = done.find(q => q.text.startsWith('UPDATE public.justcall_calls SET call_id'))
  assert.deepEqual(rename.params, ['99', 'sid:CA77'])
  assert.equal(done.find(q => q.text.includes('INSERT INTO public.justcall_calls')).params[0], '99')
  const late = await run('call.answered', { id: null, call_sid: 'CA77' }, '99')
  assert.equal(late.find(q => q.text.includes('INSERT INTO public.justcall_calls')).params[0], '99')
  assert.equal(late.some(q => q.text.startsWith('UPDATE public.justcall_calls SET call_id')), false)
})

test('only call.updated can clear notes or disposition, and talk time uses conversation time', () => {
  const info = { notes: '', disposition: '' }
  const updated = hook.normalizeEvent({ request_id: 'r', webhook_url: url, type: 'call.updated', data: { id: 5, call_info: info } }).call
  assert.equal(updated.setNotes, true); assert.equal(updated.setDisposition, true); assert.equal(updated.notes, null)
  const partial = hook.normalizeEvent({ request_id: 'r', webhook_url: url, type: 'call.updated', data: { id: 5, call_info: { notes: 'x' } } }).call
  assert.equal(partial.setNotes, true); assert.equal(partial.setDisposition, false)
  const completed = hook.normalizeEvent({ request_id: 'r', webhook_url: url, type: 'call.completed', data: { id: 5, call_info: info, call_duration: { total_duration: 180, conversation_time: 60 } } }).call
  assert.equal(completed.setNotes, false); assert.equal(completed.durationSeconds, 180); assert.equal(completed.conversationSeconds, 60)
  const source = require('node:fs').readFileSync('lib/justcall-store.ts', 'utf8')
  assert.match(source, /sum\(conversation_seconds\)/)
})

test('WhatsApp attachments arrive as one object and delivery status never moves backwards', () => {
  const media = hook.normalizeEvent({ request_id: 'r', webhook_url: url, type: 'whatsapp.message_received', data: { id: 3, message_info: { body: '', mms: { media_url: 'https://m/photo.jpg', content_type: 'image/jpeg' } } } }).message
  assert.deepEqual(media.mediaUrls, ['https://m/photo.jpg']); assert.equal(media.isMms, true)
  // Run the exact delivery-status rule from the stored SQL against sqlite, which shares CASE/lower/coalesce semantics.
  const { DatabaseSync } = require('node:sqlite')
  const source = require('node:fs').readFileSync('lib/justcall-store.ts', 'utf8')
  const rank = source.match(/const statusRank = \(column: string\) => `([^`]+)`/)[1]
  const expression = column => rank.replaceAll('${column}', column)
  const db = new DatabaseSync(':memory:')
  const moves = (oldStatus, newStatus) => db.prepare(`SELECT CASE WHEN ?2 IS NULL THEN ?1 WHEN ${expression('?2')} >= ${expression('?1')} THEN ?2 ELSE ?1 END AS status`).get(oldStatus, newStatus).status
  assert.equal(moves('delivered', 'sent'), 'delivered'); assert.equal(moves('read', 'delivered'), 'read'); assert.equal(moves('sent', 'delivered'), 'delivered')
  assert.equal(moves(null, 'sent'), 'sent'); assert.equal(moves('sent', null), 'sent'); assert.equal(moves('delivered', 'failed'), 'failed')
  assert.match(source, /statusRank\('EXCLUDED\.delivery_status'\)/)
})

test('contact panel normalizes the sender, shows attachments safely, and the webhook caps streamed bodies', () => {
  const panel = require('node:fs').readFileSync('components/admin/justcall-panel.tsx', 'utf8')
  assert.ok(panel.includes("justcallNumber: lineManaged ? '+10000000000' : toE164(line)"))
  assert.match(panel, /media_urls\?: unknown/); assert.match(panel, /Open attachment/)
  const route = require('node:fs').readFileSync('app/api/webhooks/justcall/route.ts', 'utf8')
  assert.match(route, /getReader\(\)/); assert.doesNotMatch(route, /request\.text\(\)/)
})

test('late ringing never regresses answered calls, SID reconciliation is serialized, and + numbers keep their country code', () => {
  const store = require('node:fs').readFileSync('lib/justcall-store.ts', 'utf8')
  assert.match(store, /liveRank/); assert.match(store, /pg_advisory_xact_lock/)
  const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(':memory:')
  const rank = c => `(CASE ${c} WHEN 'ended' THEN 2 WHEN 'in_progress' THEN 1 ELSE 0 END)`
  const next = (cur, inc) => db.prepare(`SELECT CASE WHEN ${rank('?2')} >= ${rank('?1')} THEN ?2 ELSE ?1 END AS s`).get(cur, inc).s
  assert.equal(next('in_progress', 'ringing'), 'in_progress'); assert.equal(next('ringing', 'in_progress'), 'in_progress'); assert.equal(next('ended', 'ringing'), 'ended')
  const panel = require('node:fs').readFileSync('components/admin/justcall-panel.tsx', 'utf8')
  assert.match(panel, /startsWith\('\+'\)\) return digits\.length/)
})

test('a first-seen call.exits_queue is live (ringing), not ended', () => {
  const src = require('node:fs').readFileSync('lib/justcall-webhook.ts', 'utf8')
  assert.match(src, /call\.exits_queue'\) return 'ringing'/)
})

const alerts = load('lib/justcall-alerts.ts', { '@/lib/justcall-api': api })
const fakeDb = (calls, texts, alreadyClaimed = []) => {
  const claimed = new Set(alreadyClaimed), delivered = new Set(), expired = new Set(), log = []
  return { log, claimed, delivered, expired, query: async (sql, params) => {
    log.push(sql)
    if (/FROM public\.justcall_calls/.test(sql)) return { rows: calls }
    if (/FROM public\.justcall_messages/.test(sql)) return { rows: texts }
    if (/INSERT INTO public\.justcall_alerts_sent/.test(sql)) { const fresh = params[0].filter(k => !claimed.has(k) || (expired.has(k) && !delivered.has(k))); fresh.forEach(k => claimed.add(k)); return { rows: fresh.map(alert_key => ({ alert_key })) } }
    if (/UPDATE public\.justcall_alerts_sent SET delivered_at/.test(sql)) { params[0].forEach(k => delivered.add(k)); return { rows: [] } }
    if (/DELETE FROM public\.justcall_alerts_sent/.test(sql)) { params[0].forEach(k => claimed.delete(k)); return { rows: [] } }
    throw new Error('unexpected query')
  } }
}
const env = { JUSTCALL_AI_LINE: '+14695238694', JUSTCALL_ALERT_TO: '+15550001111' }
const calls = [{ call_id: '1', contact_name: 'Ana', call_type: 'missed' }, { call_id: '2', contact_number: '+15551234567', call_type: 'voicemail' }]
const texts = [{ message_key: 'm1', contact_name: 'Bo' }]

test('AI alerts stay off until the AI line and owner number are set and valid', async () => {
  assert.equal((await alerts.runAlertSweep(fakeDb(calls, texts), { env: {} })).status, 'disabled')
  assert.equal((await alerts.runAlertSweep(fakeDb(calls, texts), { env: { ...env, JUSTCALL_ALERT_TO: '555' } })).status, 'disabled')
})

test('AI alerts text the owner once from the AI line and never repeat an event', async () => {
  const sent = [], db = fakeDb(calls, texts), send = async input => { sent.push(input); return { id: '1' } }
  const first = await alerts.runAlertSweep(db, { env, send })
  assert.deepEqual([first.status, first.alerted], ['sent', 3])
  assert.equal(sent[0].justcallNumber, '+14695238694'); assert.equal(sent[0].contactNumber, '+15550001111')
  assert.match(sent[0].body, /1 missed call, 1 voicemail, 1 unanswered text/)
  assert.equal((await alerts.runAlertSweep(db, { env, send })).status, 'quiet'); assert.equal(sent.length, 1)
})

test('a failed alert text is released so the next run retries it', async () => {
  const db = fakeDb(calls, texts)
  const failed = await alerts.runAlertSweep(db, { env, send: async () => { throw new Error('down') } })
  assert.equal(failed.status, 'send_failed'); assert.equal(db.claimed.size, 0)
  assert.equal((await alerts.runAlertSweep(db, { env, send: async () => ({ id: '1' }) })).status, 'sent')
})

test('staff email validates input, logs sends, and the cron route requires the secret', async () => {
  const email = load('lib/staff-email.ts', { 'server-only': {}, react: require('react'), '@react-email/components': { Text: 'p' }, '@/lib/db': { pool: {} }, '@/lib/mailer': {}, zod: require('zod') })
  assert.equal(email.sendEmailSchema.safeParse({ action: 'send_email', requestId: '11111111-1111-4111-8111-111111111111', to: 'a@b.co', subject: 'Hi\nBcc: x@y.z', body: 'x' }).success, false)
  const rows = [], keys = [], client = { query: async (sql, params) => { rows.push(params); return { rows: [] } } }
  const ok = await email.sendStaffEmail({ action: 'send_email', requestId: '11111111-1111-4111-8111-111111111111', to: 'Cust@Ex.com', subject: 'Hi', body: 'Line1\nLine2' }, { email: 'staff@auapw.com' }, { client, send: async o => { assert.equal(o.replyTo, 'staff@auapw.com'); keys.push(o.idempotencyKey); return { ok: true, providerId: 'p1' } } })
  assert.equal(ok.id, 'p1'); assert.equal(ok.logged, true); assert.equal(rows[0][1], 'cust@ex.com')
  await email.sendStaffEmail({ action: 'send_email', requestId: '11111111-1111-4111-8111-111111111111', to: 'cust@ex.com', subject: 'Hi', body: 'Line1\nLine2' }, { email: 'staff@auapw.com' }, { client, send: async o => { keys.push(o.idempotencyKey); return { ok: true, providerId: 'p1' } } })
  assert.equal(keys[0], keys[1]); assert.ok(keys[0].length > 20)
  await email.sendStaffEmail({ action: 'send_email', requestId: '22222222-2222-4222-8222-222222222222', to: 'cust@ex.com', subject: 'Hi', body: 'Line1\nLine2' }, { email: 'staff@auapw.com' }, { client, send: async o => { keys.push(o.idempotencyKey); return { ok: true, providerId: 'p3' } } })
  assert.notEqual(keys[0], keys[2], 'a deliberate new send of identical text must get a new key')
  rows.length = 3
  const brokenLog = await email.sendStaffEmail({ action: 'send_email', requestId: '11111111-1111-4111-8111-111111111111', to: 'a@b.co', subject: 'Hi', body: 'x' }, { email: 's@a.com' }, { client: { query: async () => { throw new Error('db down') } }, send: async () => ({ ok: true, providerId: 'p2' }) })
  assert.deepEqual([brokenLog.id, brokenLog.logged], ['p2', false])
  rows.length = 3
  await assert.rejects(email.sendStaffEmail({ action: 'send_email', requestId: '11111111-1111-4111-8111-111111111111', to: 'a@b.co', subject: 'Hi', body: 'x' }, { email: 's@a.com' }, { client, send: async () => ({ ok: false, error: 'boom secret detail' }) }), e => !/secret detail/.test(e.message) && e.status === 502)
  assert.equal(rows.length, 3)
  assert.match(require('node:fs').readFileSync('app/api/cron/justcall-alerts/route.ts', 'utf8'), /timingSafeEqual/)
})

test('Sales Dialer only reaches customers assigned to the signed-in sales agent', async () => {
  const dialer = load('lib/staff-dialer.ts', { 'server-only': {}, '@/lib/db': { pool: {} } })
  const seen = []
  const client = rows => ({ query: async (sql, params) => { seen.push({ sql, params }); return { rows } } })
  const staff = { id: 's1', role: 'sales_agent', email: 'a@auapw.com' }
  assert.equal(await dialer.staffCanReach(staff, { phone: '+1 (555) 123-4567' }, client([{}])), true)
  assert.equal(seen[0].params[0], 's1'); assert.equal(seen[0].params[3], '5551234567')
  assert.match(seen[0].sql, /a\.staff_id=\$1 AND s\.role=\$2 AND s\.email=\$3 AND s\.status='active'/)
  assert.equal(await dialer.staffCanReach(staff, { phone: '5551234567' }, client([])), false)
  assert.equal(await dialer.staffCanReach(staff, { phone: '123' }, client([{}])), false)
  const route = require('node:fs').readFileSync('app/api/staff/dialer/route.ts', 'utf8')
  assert.match(route, /staff\.role === 'sales_agent' && staff\.accessLevel !== 'all'/)
  assert.match(route, /justcallNumber: line/); assert.equal((route.match(/staffCanReach/g) || []).length >= 5, true)
  assert.match(route, /isSameOriginRequest/)
})

test('alert sweep looks back past the quiet period so a text just before a sweep is not lost', () => {
  const src = require('node:fs').readFileSync('lib/justcall-alerts.ts', 'utf8')
  assert.match(src, /make_interval\(mins => \$1::int \* 60 \+ \$2::int\)/)
  const routes = ['app/api/admin/justcall/route.ts', 'app/api/staff/dialer/route.ts'].map(f => require('node:fs').readFileSync(f, 'utf8'))
  routes.forEach(r => assert.match(r, /raw\.length > 64000/))
})

test('AI alerts go to every listed number and only retry when nobody received them', async () => {
  const two = { ...env, JUSTCALL_ALERT_TO: '+15550001111, +15550002222,+15550001111' }
  const sent = [], db = fakeDb(calls, texts)
  const result = await alerts.runAlertSweep(db, { env: two, send: async i => { sent.push(i.contactNumber); return { id: '1' } } })
  assert.deepEqual(sent, ['+15550001111', '+15550002222']); assert.equal(result.recipients, 2)
  const partial = fakeDb(calls, texts)
  const half = await alerts.runAlertSweep(partial, { env: two, send: async i => { if (i.contactNumber.endsWith('2222')) throw new Error('x'); return { id: '1' } } })
  assert.deepEqual([half.status, half.recipients, half.failedRecipients], ['sent', 1, 1]); assert.equal(partial.claimed.size, 3)
  const none = fakeDb(calls, texts)
  assert.equal((await alerts.runAlertSweep(none, { env: two, send: async () => { throw new Error('x') } })).status, 'send_failed'); assert.equal(none.claimed.size, 0)
  assert.equal((await alerts.runAlertSweep(fakeDb(calls, texts), { env: { ...env, JUSTCALL_ALERT_TO: '+15550001111,bad' } })).status, 'disabled')
})

test('alert candidates exclude already-alerted events before the limit, and the dialer pages and searches assigned customers', () => {
  const fs = require('node:fs'), alertsSrc = fs.readFileSync('lib/justcall-alerts.ts', 'utf8')
  assert.equal((alertsSrc.match(/NOT EXISTS \(SELECT 1 FROM public\.justcall_alerts_sent/g) || []).length, 2)
  assert.doesNotMatch(alertsSrc, /LIMIT 50`/)
  const page = fs.readFileSync('app/staff/dialer/page.tsx', 'utf8'), view = fs.readFileSync('components/staff/sales-dialer.tsx', 'utf8')
  assert.match(page, /getAssignedWorkspace\(query, page\)/); assert.match(page, /hasMore\.customers/)
  assert.match(view, /Next page/); assert.match(view, /name="q"/)
})

test('account analytics validates the range, sends the JustCall query, and passes on only known numeric fields', async () => {
  assert.equal(api.analyticsRangeSchema.safeParse({ from: '2026-12-01', to: '2026-12-31' }).success, true)
  for (const bad of [{ from: '2026-12-10', to: '2026-12-01' }, { from: '2026-01-01', to: '2026-03-01' }, { from: '2026-02-30', to: '2026-03-01' }, { from: 'x', to: '2026-03-01' }]) assert.equal(api.analyticsRangeSchema.safeParse(bad).success, false, JSON.stringify(bad))
  const seen = []
  const fetcher = async (url, init) => { seen.push([String(url), init]); return { ok: true, status: 200, json: async () => ({ summary: { total_calls: 150, sla_rate_30sec: 95, evil: 9, avg_talk_time: 'x', avg_ring_time: Infinity } }) } }
  const out = await api.getAccountAnalytics({ from: '2026-12-01', to: '2026-12-07' }, { env: { JUSTCALL_API_KEY: 'k', JUSTCALL_API_SECRET: 's' }, fetcher })
  assert.deepEqual(out.summary, { total_calls: 150, sla_rate_30sec: 95 })
  assert.equal(seen[0][0], 'https://api.justcall.io/v2.1/calls/analytics/account?from_date=2026-12-01&to_date=2026-12-07')
  assert.equal(seen[0][1].headers.Authorization, 'k:s'); assert.equal(seen[0][1].redirect, 'error')
  await assert.rejects(api.getAccountAnalytics({ from: '2026-12-01', to: '2026-12-07' }, { env: { JUSTCALL_API_KEY: 'k', JUSTCALL_API_SECRET: 's' }, fetcher: async () => ({ ok: false, status: 403, json: async () => ({ message: 'secret detail' }) }) }), e => e.status === 403 && !/secret detail/.test(e.message))
  await assert.rejects(api.getAccountAnalytics({ from: '2026-12-01', to: '2026-12-07' }, { env: {}, fetcher }), e => e.status === 503)
  const route = require('node:fs').readFileSync('app/api/admin/justcall/route.ts', 'utf8')
  assert.match(route, /view'\) === 'analytics'/); assert.ok(route.indexOf('getAdminSession()') < route.indexOf("'analytics'"))
})

test('an alert claim expires if a sweep dies before its text is confirmed, but a delivered alert is never repeated', async () => {
  const sent = [], db = fakeDb(calls, texts), send = async i => { sent.push(i.body); return { id: '1' } }
  // A sweep claimed the events and died before sending: nothing is delivered yet.
  await db.query('INSERT INTO public.justcall_alerts_sent', [['call:1', 'call:2', 'text:m1']])
  assert.equal((await alerts.runAlertSweep(db, { env, send })).status, 'quiet'); assert.equal(sent.length, 0, 'an active claim must not be taken over')
  db.expired.add('call:1'); db.expired.add('call:2'); db.expired.add('text:m1')
  const resumed = await alerts.runAlertSweep(db, { env, send })
  assert.equal(resumed.status, 'sent'); assert.equal(sent.length, 1, 'the interrupted events are texted once the lease has expired')
  assert.deepEqual([...db.delivered].sort(), ['call:1', 'call:2', 'text:m1'])
  assert.equal((await alerts.runAlertSweep(db, { env, send })).status, 'quiet'); assert.equal(sent.length, 1, 'delivered events are never repeated, even after the lease')
  const src = require('node:fs').readFileSync('lib/justcall-alerts.ts', 'utf8')
  assert.match(src, /delivered_at IS NOT NULL OR x\.sent_at > NOW\(\)/)
})

test('a retried email send writes one history row', async () => {
  const email = load('lib/staff-email.ts', { 'server-only': {}, react: require('react'), '@react-email/components': { Text: 'p' }, '@/lib/db': { pool: {} }, '@/lib/mailer': {}, zod: require('zod') })
  const seen = new Set(), client = { query: async (sql, params) => { assert.match(sql, /ON CONFLICT \(send_key\) DO NOTHING/); seen.add(params[6]); return { rows: [] } } }
  const input = { action: 'send_email', requestId: '33333333-3333-4333-8333-333333333333', to: 'a@b.co', subject: 'Hi', body: 'x' }
  for (let i = 0; i < 2; i++) await email.sendStaffEmail(input, { email: 's@a.com' }, { client, send: async o => { return { ok: true, providerId: 'p' } } })
  assert.equal(seen.size, 1, 'both attempts carry the same send key')
  const sql = require('node:fs').readFileSync('scripts/justcall.sql', 'utf8')
  assert.match(sql, /UNIQUE INDEX IF NOT EXISTS crm_staff_emails_send_key_idx/); assert.match(sql, /delivered_at TIMESTAMPTZ/)
})

test('a failed or undelivered staff reply does not silence an unanswered-text alert, and the dialer resets its selection per page', () => {
  const fs = require('node:fs'), src = fs.readFileSync('lib/justcall-alerts.ts', 'utf8'), page = fs.readFileSync('app/staff/dialer/page.tsx', 'utf8')
  assert.match(src, /NOT IN \('failed','undelivered'\) AND o\.sent_at > m\.sent_at/)
  assert.match(page, /<SalesDialer key=\{`\$\{query \?\? ''\}:\$\{page\}`\}/)
})
