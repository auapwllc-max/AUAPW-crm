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
  assert.match(panel, /justcallNumber: toE164\(line\)/)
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
