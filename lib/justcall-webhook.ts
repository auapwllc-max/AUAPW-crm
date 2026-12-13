import { createHmac, timingSafeEqual } from 'node:crypto'

/** Pure JustCall webhook helpers: signature verification and event normalization.
 * No database or network access lives here so the rules can be tested directly. */

export const CALL_EVENT_TYPES = [
  'call.incoming', 'call.answered', 'call.missed', 'call.voicemail', 'call.enters_queue', 'call.exits_queue',
  'call.initiated', 'call.completed', 'call.updated', 'call.ai_voice_agent', 'jc.call_ai_generated',
] as const
export const MESSAGE_EVENT_TYPES = [
  'sms.sent_received', 'sms.sent', 'sms.received', 'sms.status_updated',
  'whatsapp.message_sent', 'whatsapp.message_received', 'whatsapp.message_status_updated',
] as const
export type LiveCallState = 'ringing' | 'in_progress' | 'ended'

export interface NormalizedCall {
  /** The numeric JustCall ID, or `sid:<call_sid>` while JustCall has not yet assigned one (live events carry a null ID). */
  callId: string
  numericId: string | null
  callSid: string | null
  direction: string | null
  contactNumber: string | null
  phoneKey: string | null
  contactName: string | null
  lineNumber: string | null
  lineName: string | null
  agentId: string | null
  agentName: string | null
  agentEmail: string | null
  startedAt: string | null
  callType: string | null
  disposition: string | null
  notes: string | null
  recordingUrl: string | null
  voicemailTranscription: string | null
  durationSeconds: number | null
  conversationSeconds: number | null
  /** True when this event explicitly carries the field, so an empty value is a deliberate clear (call.updated only). */
  setNotes: boolean
  setDisposition: boolean
  aiSummary: string | null
  aiSentiment: string | null
  aiScore: number | null
  transcript: unknown[] | null
  liveState: LiveCallState | null
  eventType: string
}
export interface NormalizedMessage {
  messageId: string
  medium: 'sms' | 'whatsapp'
  direction: string | null
  contactNumber: string | null
  phoneKey: string | null
  contactName: string | null
  lineNumber: string | null
  agentId: string | null
  agentName: string | null
  body: string | null
  isMms: boolean
  mediaUrls: string[]
  deliveryStatus: string | null
  sentAt: string | null
  eventType: string
}
export type NormalizedEvent =
  | { kind: 'call'; call: NormalizedCall }
  | { kind: 'message'; message: NormalizedMessage }
  | { kind: 'ignored'; reason: string }

export interface WebhookEnvelope { request_id: string; webhook_url: string; type: string; data: Record<string, unknown> }

/** JustCall signs `{API_SECRET}|{urlencode(webhook_url)}|{type}|{timestamp}` with HMAC-SHA256 (hex). The body is not signed,
 * so the delivery ID and the object are separately bounded by the caller. */
export function expectedSignature(secret: string, webhookUrl: string, type: string, timestamp: string): string {
  return createHmac('sha256', secret).update(`${secret}|${encodeURIComponent(webhookUrl)}|${type}|${timestamp}`, 'utf8').digest('hex')
}
/** Accepts epoch seconds, epoch milliseconds, or `YYYY-MM-DD HH:MM:SS` / ISO text (read as UTC). JustCall documents this header as an integer
 * but shows a date-time example, so every form is understood. Returns epoch milliseconds, or null when unreadable. */
export function parseProviderTimestamp(value: string): number | null {
  const trimmed = value.trim()
  if (/^\d{9,13}$/.test(trimmed)) { const n = Number(trimmed); return trimmed.length >= 13 ? n : n * 1000 }
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/.exec(trimmed)
  if (!match) return null
  const parsed = Date.parse(`${match[1]}T${match[2]}${match[3] ?? 'Z'}`)
  return Number.isNaN(parsed) ? null : parsed
}
export const DEFAULT_MAX_AGE_SECONDS = 24 * 60 * 60

/** Checks the signature headers against the envelope using the API secret. Returns true only for a valid, fresh, v1 signature.
 * The signature does not cover the body, so a captured header set could be replayed with new data; the freshness window
 * (default 24 hours because the timestamp's time zone is undocumented; tighten with JUSTCALL_WEBHOOK_MAX_AGE_SECONDS) limits that. */
export function verifyWebhookSignature(
  secret: string | undefined,
  headers: { get(name: string): string | null },
  envelope: Pick<WebhookEnvelope, 'webhook_url' | 'type'>,
  options: { nowMs?: number; maxAgeSeconds?: number } = {},
): boolean {
  if (!secret || !secret.trim()) return false
  const signature = headers.get('x-justcall-signature')?.trim().toLowerCase()
  const timestamp = headers.get('x-justcall-request-timestamp')?.trim()
  const version = headers.get('x-justcall-signature-version')?.trim().toLowerCase()
  if (!signature || !timestamp || version !== 'v1' || !/^[0-9a-f]{64}$/.test(signature) || timestamp.length > 64) return false
  const expected = Buffer.from(expectedSignature(secret.trim(), envelope.webhook_url, envelope.type, timestamp), 'hex')
  const supplied = Buffer.from(signature, 'hex')
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return false
  const sent = parseProviderTimestamp(timestamp)
  const maxAge = options.maxAgeSeconds && options.maxAgeSeconds > 0 ? options.maxAgeSeconds : DEFAULT_MAX_AGE_SECONDS
  return sent !== null && Math.abs((options.nowMs ?? Date.now()) - sent) <= maxAge * 1000
}

const asObject = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
function text(value: unknown, max = 500): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) value = String(value)
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : null
}
function id(value: unknown): string | null {
  const v = text(value, 64)
  return v && /^[A-Za-z0-9_.:-]{1,64}$/.test(v) ? v : null
}
function longText(value: unknown): string | null { return text(value, 20_000) }
function finiteNumber(value: unknown): number | null { return typeof value === 'number' && Number.isFinite(value) ? value : null }
/** Last ten digits match US numbers with or without the country code. */
/** Returns the last ten digits of a phone number (7 to 20 digits accepted), or null. Accepts strings or numbers. */
export function phoneKey(value: unknown): string | null {
  const digits = typeof value === 'string' || typeof value === 'number' ? String(value).replace(/\D/g, '') : ''
  return digits.length >= 7 && digits.length <= 20 ? digits.slice(-10) : null
}
function utcTimestamp(date: unknown, time: unknown): string | null {
  if (typeof date !== 'string' || typeof time !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}:\d{2}$/.test(time)) return null
  const parsed = new Date(`${date}T${time}Z`)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
}
function liveState(type: string): LiveCallState | null {
  if (type === 'call.incoming' || type === 'call.initiated' || type === 'call.enters_queue' || type === 'call.exits_queue') return 'ringing' // leaving the queue means the call is being connected; a first-seen exit must not be stored as ended
  if (type === 'call.answered') return 'in_progress'
  if (type === 'call.missed' || type === 'call.voicemail' || type === 'call.completed') return 'ended'
  return null
}

/** Parses the raw request body. Returns the envelope, or null when it is not JSON or lacks request_id, webhook_url, type or data. */
export function parseEnvelope(raw: string): WebhookEnvelope | null {
  let value: unknown
  try { value = JSON.parse(raw) } catch { return null }
  const body = asObject(value), data = asObject(body?.data)
  const requestId = text(body?.request_id, 100), webhookUrl = text(body?.webhook_url, 2000), type = text(body?.type, 80)
  if (!body || !data || !requestId || !webhookUrl || !type) return null
  return { request_id: requestId, webhook_url: webhookUrl, type, data }
}

/** Reduces one verified delivery to a call, a message, or an ignored result. Field lengths are bounded and unknown types are ignored. */
export function normalizeEvent(envelope: WebhookEnvelope): NormalizedEvent {
  const { type, data } = envelope
  if ((CALL_EVENT_TYPES as readonly string[]).includes(type)) {
    const numericId = id(data.id), callSid = id(data.call_sid)
    // call.incoming, call.answered and call.initiated arrive with id null; they are correlated by call_sid until the numeric ID exists.
    const callId = numericId ?? (callSid ? `sid:${callSid}` : null)
    if (!callId) return { kind: 'ignored', reason: 'call event without a usable call ID or call_sid' }
    if (type === 'call.ai_voice_agent') return { kind: 'ignored', reason: 'AI voice agent action data is not stored' }
    const info = asObject(data.call_info) ?? {}, duration = asObject(data.call_duration) ?? {}, ai = asObject(data.justcall_ai) ?? {}
    const transcript = Array.isArray(ai.call_transcription) && ai.call_transcription.length ? ai.call_transcription.slice(0, 2000) : null
    const number = text(data.contact_number, 40)
    return { kind: 'call', call: {
      callId, numericId, callSid, direction: text(info.direction, 40), contactNumber: number, phoneKey: phoneKey(number),
      contactName: text(data.contact_name, 200), lineNumber: text(data.justcall_number, 40), lineName: text(data.justcall_line_name, 120),
      agentId: id(data.agent_id), agentName: text(data.agent_name, 200), agentEmail: text(data.agent_email, 320),
      startedAt: utcTimestamp(data.call_date, data.call_time), callType: text(info.type, 60), disposition: text(info.disposition, 120),
      notes: longText(info.notes), recordingUrl: text(info.recording, 2000), voicemailTranscription: longText(info.voicemail_transcription),
      durationSeconds: finiteNumber(duration.total_duration), conversationSeconds: finiteNumber(duration.conversation_time),
      setNotes: type === 'call.updated' && Object.hasOwn(info, 'notes'), setDisposition: type === 'call.updated' && Object.hasOwn(info, 'disposition'),
      aiSummary: longText(ai.call_summary), aiSentiment: text(ai.customer_sentiment, 60), aiScore: finiteNumber(ai.call_score) || null,
      transcript, liveState: liveState(type), eventType: type,
    } }
  }
  if ((MESSAGE_EVENT_TYPES as readonly string[]).includes(type)) {
    const messageId = id(data.id), whatsapp = type.startsWith('whatsapp.')
    if (!messageId) return { kind: 'ignored', reason: 'message event without a usable message ID' }
    const info = asObject(whatsapp ? data.message_info : data.sms_info) ?? {}
    // SMS sends `mms` as an array; WhatsApp documents a single object with `media_url`.
    const attachments = Array.isArray(info.mms) ? info.mms : asObject(info.mms) ? [info.mms] : []
    const media = attachments.map(item => text(asObject(item)?.media_url, 2000)).filter((u): u is string => Boolean(u)).slice(0, 10)
    const number = text(data.contact_number, 40)
    return { kind: 'message', message: {
      messageId, medium: whatsapp ? 'whatsapp' : 'sms', direction: text(data.direction, 40), contactNumber: number, phoneKey: phoneKey(number),
      contactName: text(data.contact_name, 200), lineNumber: text(data.justcall_number, 40), agentId: id(data.agent_id), agentName: text(data.agent_name, 200),
      body: longText(info.body), isMms: info.is_mms === true || String(info.is_mms).toLowerCase() === 'yes' || media.length > 0, mediaUrls: media,
      deliveryStatus: text(data.delivery_status, 60), sentAt: whatsapp ? utcTimestamp(data.message_date, data.message_time) : utcTimestamp(data.sms_date, data.sms_time), eventType: type,
    } }
  }
  return { kind: 'ignored', reason: `unsupported event type ${type.slice(0, 40)}` }
}
