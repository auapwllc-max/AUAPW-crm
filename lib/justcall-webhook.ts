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
  callId: string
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
export function verifyWebhookSignature(secret: string | undefined, headers: { get(name: string): string | null }, envelope: Pick<WebhookEnvelope, 'webhook_url' | 'type'>): boolean {
  if (!secret || !secret.trim()) return false
  const signature = headers.get('x-justcall-signature')?.trim().toLowerCase()
  const timestamp = headers.get('x-justcall-request-timestamp')?.trim()
  const version = headers.get('x-justcall-signature-version')?.trim().toLowerCase()
  if (!signature || !timestamp || version !== 'v1' || !/^[0-9a-f]{64}$/.test(signature) || timestamp.length > 64) return false
  const expected = Buffer.from(expectedSignature(secret.trim(), envelope.webhook_url, envelope.type, timestamp), 'hex')
  const supplied = Buffer.from(signature, 'hex')
  return expected.length === supplied.length && timingSafeEqual(expected, supplied)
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
  if (type === 'call.incoming' || type === 'call.initiated' || type === 'call.enters_queue') return 'ringing'
  if (type === 'call.answered') return 'in_progress'
  if (type === 'call.missed' || type === 'call.voicemail' || type === 'call.completed') return 'ended'
  return null
}

export function parseEnvelope(raw: string): WebhookEnvelope | null {
  let value: unknown
  try { value = JSON.parse(raw) } catch { return null }
  const body = asObject(value), data = asObject(body?.data)
  const requestId = text(body?.request_id, 100), webhookUrl = text(body?.webhook_url, 2000), type = text(body?.type, 80)
  if (!body || !data || !requestId || !webhookUrl || !type) return null
  return { request_id: requestId, webhook_url: webhookUrl, type, data }
}

export function normalizeEvent(envelope: WebhookEnvelope): NormalizedEvent {
  const { type, data } = envelope
  if ((CALL_EVENT_TYPES as readonly string[]).includes(type)) {
    const callId = id(data.id)
    if (!callId) return { kind: 'ignored', reason: 'call event without a usable call ID' }
    if (type === 'call.ai_voice_agent') return { kind: 'ignored', reason: 'AI voice agent action data is not stored' }
    const info = asObject(data.call_info) ?? {}, duration = asObject(data.call_duration) ?? {}, ai = asObject(data.justcall_ai) ?? {}
    const transcript = Array.isArray(ai.call_transcription) && ai.call_transcription.length ? ai.call_transcription.slice(0, 2000) : null
    const number = text(data.contact_number, 40)
    return { kind: 'call', call: {
      callId, callSid: id(data.call_sid), direction: text(info.direction, 40), contactNumber: number, phoneKey: phoneKey(number),
      contactName: text(data.contact_name, 200), lineNumber: text(data.justcall_number, 40), lineName: text(data.justcall_line_name, 120),
      agentId: id(data.agent_id), agentName: text(data.agent_name, 200), agentEmail: text(data.agent_email, 320),
      startedAt: utcTimestamp(data.call_date, data.call_time), callType: text(info.type, 60), disposition: text(info.disposition, 120),
      notes: longText(info.notes), recordingUrl: text(info.recording, 2000), voicemailTranscription: longText(info.voicemail_transcription),
      durationSeconds: finiteNumber(duration.total_duration) ?? finiteNumber(duration.conversation_time),
      aiSummary: longText(ai.call_summary), aiSentiment: text(ai.customer_sentiment, 60), aiScore: finiteNumber(ai.call_score) || null,
      transcript, liveState: liveState(type), eventType: type,
    } }
  }
  if ((MESSAGE_EVENT_TYPES as readonly string[]).includes(type)) {
    const messageId = id(data.id), whatsapp = type.startsWith('whatsapp.')
    if (!messageId) return { kind: 'ignored', reason: 'message event without a usable message ID' }
    const info = asObject(whatsapp ? data.message_info : data.sms_info) ?? {}
    const media = Array.isArray(info.mms) ? info.mms.map(item => text(asObject(item)?.media_url, 2000)).filter((u): u is string => Boolean(u)).slice(0, 10) : []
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
