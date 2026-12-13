import 'server-only'
import { pool } from '@/lib/db'
import { normalizeEvent, type NormalizedCall, type NormalizedMessage, type WebhookEnvelope } from '@/lib/justcall-webhook'

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }> }

/** Live state only moves forward: ringing, then in progress, then ended. A late ringing event never replaces an answered or finished call. */
const liveRank = (column: string) => `(CASE ${column} WHEN 'ended' THEN 2 WHEN 'in_progress' THEN 1 ELSE 0 END)`
const CALL_UPSERT = `INSERT INTO public.justcall_calls(call_id,call_sid,direction,contact_number,phone_key,contact_name,line_number,line_name,agent_id,agent_name,agent_email,started_at,call_type,disposition,notes,recording_url,voicemail_transcription,duration_seconds,conversation_seconds,ai_summary,ai_sentiment,ai_score,transcript,live_state,last_event_type)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$25,$19,$20,$21,$22::jsonb,COALESCE($23,'ended'),$24)
  ON CONFLICT(call_id) DO UPDATE SET
    call_sid=COALESCE(EXCLUDED.call_sid,justcall_calls.call_sid), direction=COALESCE(EXCLUDED.direction,justcall_calls.direction),
    contact_number=COALESCE(EXCLUDED.contact_number,justcall_calls.contact_number), phone_key=COALESCE(EXCLUDED.phone_key,justcall_calls.phone_key),
    contact_name=COALESCE(EXCLUDED.contact_name,justcall_calls.contact_name), line_number=COALESCE(EXCLUDED.line_number,justcall_calls.line_number),
    line_name=COALESCE(EXCLUDED.line_name,justcall_calls.line_name), agent_id=COALESCE(EXCLUDED.agent_id,justcall_calls.agent_id),
    agent_name=COALESCE(EXCLUDED.agent_name,justcall_calls.agent_name), agent_email=COALESCE(EXCLUDED.agent_email,justcall_calls.agent_email),
    started_at=COALESCE(justcall_calls.started_at,EXCLUDED.started_at), call_type=COALESCE(EXCLUDED.call_type,justcall_calls.call_type),
    -- A call.updated that carries an empty note or disposition is an explicit clear; every other event only fills in.
    disposition=CASE WHEN $26::boolean THEN EXCLUDED.disposition ELSE COALESCE(EXCLUDED.disposition,justcall_calls.disposition) END,
    notes=CASE WHEN $27::boolean THEN EXCLUDED.notes ELSE COALESCE(EXCLUDED.notes,justcall_calls.notes) END,
    recording_url=COALESCE(EXCLUDED.recording_url,justcall_calls.recording_url),
    voicemail_transcription=COALESCE(EXCLUDED.voicemail_transcription,justcall_calls.voicemail_transcription),
    duration_seconds=COALESCE(EXCLUDED.duration_seconds,justcall_calls.duration_seconds),
    conversation_seconds=COALESCE(EXCLUDED.conversation_seconds,justcall_calls.conversation_seconds), ai_summary=COALESCE(EXCLUDED.ai_summary,justcall_calls.ai_summary),
    ai_sentiment=COALESCE(EXCLUDED.ai_sentiment,justcall_calls.ai_sentiment), ai_score=COALESCE(EXCLUDED.ai_score,justcall_calls.ai_score),
    transcript=COALESCE(EXCLUDED.transcript,justcall_calls.transcript),
    -- Delivery order is not guaranteed: a finished call is never moved back to ringing or in progress by a late event.
    live_state=CASE WHEN $23::text IS NULL THEN justcall_calls.live_state WHEN ${liveRank('EXCLUDED.live_state')} >= ${liveRank('justcall_calls.live_state')} THEN EXCLUDED.live_state ELSE justcall_calls.live_state END,
    last_event_type=EXCLUDED.last_event_type, updated_at=NOW()`

/** Delivery only moves forward: a late `sent` event never replaces `delivered` or `read`. Unknown provider words rank as sent. */
const statusRank = (column: string) => `(CASE lower(coalesce(${column},'')) WHEN '' THEN -1 WHEN 'queued' THEN 0 WHEN 'scheduled' THEN 0 WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'received' THEN 2 WHEN 'failed' THEN 2 WHEN 'undelivered' THEN 2 WHEN 'read' THEN 3 ELSE 1 END)`
const MESSAGE_UPSERT = `INSERT INTO public.justcall_messages(message_key,medium,direction,contact_number,phone_key,contact_name,line_number,agent_id,agent_name,body,is_mms,media_urls,delivery_status,sent_at,last_event_type)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15)
  ON CONFLICT(message_key) DO UPDATE SET
    direction=COALESCE(EXCLUDED.direction,justcall_messages.direction), contact_number=COALESCE(EXCLUDED.contact_number,justcall_messages.contact_number),
    phone_key=COALESCE(EXCLUDED.phone_key,justcall_messages.phone_key), contact_name=COALESCE(EXCLUDED.contact_name,justcall_messages.contact_name),
    line_number=COALESCE(EXCLUDED.line_number,justcall_messages.line_number), agent_id=COALESCE(EXCLUDED.agent_id,justcall_messages.agent_id),
    agent_name=COALESCE(EXCLUDED.agent_name,justcall_messages.agent_name), body=COALESCE(EXCLUDED.body,justcall_messages.body),
    is_mms=justcall_messages.is_mms OR EXCLUDED.is_mms, media_urls=CASE WHEN jsonb_array_length(EXCLUDED.media_urls)>0 THEN EXCLUDED.media_urls ELSE justcall_messages.media_urls END,
    delivery_status=CASE WHEN EXCLUDED.delivery_status IS NULL THEN justcall_messages.delivery_status WHEN ${statusRank('EXCLUDED.delivery_status')} >= ${statusRank('justcall_messages.delivery_status')} THEN EXCLUDED.delivery_status ELSE justcall_messages.delivery_status END, sent_at=COALESCE(justcall_messages.sent_at,EXCLUDED.sent_at),
    last_event_type=EXCLUDED.last_event_type, updated_at=NOW()`

const callParams = (c: NormalizedCall, key: string) => [key, c.callSid, c.direction, c.contactNumber, c.phoneKey, c.contactName, c.lineNumber, c.lineName, c.agentId, c.agentName, c.agentEmail, c.startedAt, c.callType, c.disposition, c.notes, c.recordingUrl, c.voicemailTranscription, c.durationSeconds, c.aiSummary, c.aiSentiment, c.aiScore, c.transcript ? JSON.stringify(c.transcript) : null, c.liveState, c.eventType, c.conversationSeconds, c.setDisposition, c.setNotes]
const messageParams = (m: NormalizedMessage) => [`${m.medium}:${m.messageId}`, m.medium, m.direction, m.contactNumber, m.phoneKey, m.contactName, m.lineNumber, m.agentId, m.agentName, m.body, m.isMms, JSON.stringify(m.mediaUrls), m.deliveryStatus, m.sentAt, m.eventType]

/** Live events have no numeric ID, so they are stored under `sid:<call_sid>`. When the numeric ID arrives that row is renamed;
 * an ID-less event arriving late joins the row that already exists for its call_sid. */
async function resolveCallKey(client: Queryable, call: NormalizedCall): Promise<string> {
  if (!call.callSid) return call.callId
  // Two deliveries for the same unseen call_sid can run at once; the per-SID lock makes the second wait and then see the first one's row.
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`justcall-call:${call.callSid}`])
  const found = await client.query(`SELECT call_id FROM public.justcall_calls WHERE call_sid=$1 ORDER BY (call_id LIKE 'sid:%') ASC, created_at ASC LIMIT 1`, [call.callSid])
  const existing = found.rows[0]?.call_id
  if (typeof existing !== 'string' || existing === call.callId) return call.callId
  if (call.numericId && existing.startsWith('sid:')) {
    await client.query(`UPDATE public.justcall_calls SET call_id=$1 WHERE call_id=$2 AND NOT EXISTS (SELECT 1 FROM public.justcall_calls WHERE call_id=$1)`, [call.callId, existing])
    return call.callId
  }
  return call.numericId ? call.callId : existing
}

/** Stores one verified delivery. The delivery ID and the data change commit together, so a failed write is retried by JustCall
 * instead of being silently marked as processed. Returns false for an already-processed delivery. */
export async function storeWebhookEvent(envelope: WebhookEnvelope, client: Queryable & { release?: () => void } = pool as unknown as Queryable): Promise<'stored' | 'duplicate' | 'ignored'> {
  const normalized = normalizeEvent(envelope)
  const own = client === (pool as unknown as Queryable)
  const connection = own ? await (pool as unknown as { connect: () => Promise<Queryable & { release: () => void }> }).connect() : client
  try {
    await connection.query('BEGIN')
    const inserted = await connection.query('INSERT INTO public.justcall_webhook_events(request_id,event_type) VALUES($1,$2) ON CONFLICT(request_id) DO NOTHING RETURNING request_id', [envelope.request_id, envelope.type])
    if (!inserted.rows[0]) { await connection.query('ROLLBACK'); return 'duplicate' }
    if (normalized.kind === 'call') await connection.query(CALL_UPSERT, callParams(normalized.call, await resolveCallKey(connection, normalized.call)))
    else if (normalized.kind === 'message') await connection.query(MESSAGE_UPSERT, messageParams(normalized.message))
    await connection.query('COMMIT')
    return normalized.kind === 'ignored' ? 'ignored' : 'stored'
  } catch (error) {
    await connection.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally { if (own) (connection as { release: () => void }).release() }
}

const CALL_COLUMNS = `call_id,direction,contact_number,contact_name,line_number,line_name,agent_id,agent_name,started_at,call_type,disposition,notes,recording_url,voicemail_transcription,duration_seconds,ai_summary,ai_sentiment,ai_score,live_state,updated_at`

/** Reads `phone` (any format, last ten digits used) and returns `{ phoneKey, calls, messages, limits }`, newest first. Optional `client` is for tests.
 * Calls and messages for one phone number (last ten digits), newest first. Transcripts are not part of this list. */
export async function readPhoneTimeline(phone: string, client: Queryable = pool as unknown as Queryable) {
  const digits = phone.replace(/\D/g, '')
  if (digits.length < 7 || digits.length > 20) throw Object.assign(new Error('Enter a phone number with at least seven digits.'), { status: 400 })
  const key = digits.slice(-10)
  const [calls, messages] = await Promise.all([
    client.query(`SELECT ${CALL_COLUMNS} FROM public.justcall_calls WHERE phone_key=$1 ORDER BY coalesce(started_at,created_at) DESC LIMIT 50`, [key]),
    client.query(`SELECT message_key,medium,direction,contact_number,contact_name,line_number,agent_name,body,is_mms,media_urls,delivery_status,sent_at,updated_at FROM public.justcall_messages WHERE phone_key=$1 ORDER BY coalesce(sent_at,created_at) DESC LIMIT 100`, [key]),
  ])
  return { phoneKey: key, calls: calls.rows, messages: messages.rows, limits: { calls: 50, messages: 100 } }
}

/** Returns `{ checkedAt, live, today, note }`: live calls and per-agent totals for today. Optional `client` is for tests.
 * Calls JustCall reported as ringing or in progress and not ended within the last two hours (a missed end event must not pin a call forever). */
export async function readLiveCalls(client: Queryable = pool as unknown as Queryable) {
  const live = await client.query(`SELECT ${CALL_COLUMNS} FROM public.justcall_calls WHERE live_state<>'ended' AND updated_at > NOW() - INTERVAL '2 hours' ORDER BY updated_at DESC LIMIT 100`)
  const today = await client.query(`SELECT agent_id, max(agent_name) AS agent_name, count(*)::int AS calls, count(*) FILTER(WHERE call_type='missed')::int AS missed,
      coalesce(sum(conversation_seconds),0)::int AS talk_seconds
    FROM public.justcall_calls WHERE coalesce(started_at,created_at) >= date_trunc('day', NOW()) GROUP BY agent_id ORDER BY calls DESC LIMIT 100`)
  return { checkedAt: new Date().toISOString(), live: live.rows, today: today.rows, note: 'Live state comes from JustCall webhooks. It shows who is on a call; listening in or whispering is not available through the JustCall API.' }
}
