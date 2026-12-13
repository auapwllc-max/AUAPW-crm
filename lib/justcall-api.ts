import { z } from 'zod'

/** Outbound JustCall REST calls. Credentials stay on the server; the origin is fixed and redirects are refused. */
const JUSTCALL_API = 'https://api.justcall.io/v2.1'
const e164 = z.string().trim().regex(/^\+[1-9]\d{6,14}$/, 'Use international format, for example +15551234567.')

export const sendSmsSchema = z.object({
  action: z.literal('send_sms'),
  contactNumber: e164,
  justcallNumber: e164,
  body: z.string().trim().min(1).max(1600),
  restrictOnce: z.boolean().optional(),
}).strict()
export const syncContactSchema = z.object({
  action: z.literal('sync_contact'),
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().max(100).optional(),
  contactNumber: e164,
  email: z.string().trim().email().max(200).optional(),
  company: z.string().trim().max(200).optional(),
}).strict()

export class JustCallApiError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}
function authorization(env: Record<string, string | undefined>) {
  const key = env.JUSTCALL_API_KEY?.trim(), secret = env.JUSTCALL_API_SECRET?.trim()
  if (!key || !secret || /[\s\r\n]/.test(key + secret)) throw new JustCallApiError('Configure JUSTCALL_API_KEY and JUSTCALL_API_SECRET in protected deployment settings.', 503)
  return `${key}:${secret}`
}
function errorMessage(status: number) {
  return status === 401 ? 'JustCall rejected the saved API credentials.' : status === 403 ? 'JustCall refused this request (validation or permission).' : status === 429 ? 'JustCall rate limit reached. Retry shortly.' : status === 400 ? 'JustCall rejected the request fields.' : 'JustCall could not complete the request.'
}
async function call(path: string, body: unknown, deps: { env?: Record<string, string | undefined>; fetcher?: typeof fetch } = {}) {
  const response = await (deps.fetcher || fetch)(`${JUSTCALL_API}${path}`, {
    method: 'POST', headers: { Authorization: authorization(deps.env || process.env), Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body), cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15_000),
  })
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null
  if (!response.ok) {
    // Provider error text is never forwarded to the browser.
    throw new JustCallApiError(errorMessage(response.status), response.status === 401 || response.status >= 500 ? 502 : response.status)
  }
  return payload
}

/** Sends one SMS from a JustCall line. The caller must have authorized the person and confirmed the recipient. */
export async function sendSms(input: z.infer<typeof sendSmsSchema>, deps?: Parameters<typeof call>[2]) {
  const payload = await call('/texts/new', { justcall_number: input.justcallNumber, contact_number: input.contactNumber, body: input.body, restrict_once: input.restrictOnce ? 'Yes' : 'No' }, deps)
  return { id: payload && (typeof payload.id === 'string' || typeof payload.id === 'number') ? String(payload.id) : null }
}
/** Pushes one CRM contact to JustCall for the whole team (across_team). */
export async function syncContactToJustCall(input: z.infer<typeof syncContactSchema>, deps?: Parameters<typeof call>[2]) {
  const payload = await call('/contacts', {
    first_name: input.firstName, contact_number: input.contactNumber, across_team: true,
    ...(input.lastName ? { last_name: input.lastName } : {}), ...(input.email ? { email: input.email } : {}), ...(input.company ? { company: input.company } : {}),
  }, deps)
  return { status: payload && typeof payload.status === 'string' ? payload.status : null }
}

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD dates.').refine(v => { const d = new Date(`${v}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v }, 'Use a real calendar date.')
/** JustCall allows one month per request. */
export const analyticsRangeSchema = z.object({ from: ymd, to: ymd }).strict().superRefine((value, ctx) => {
  const from = new Date(`${value.from}T00:00:00Z`), to = new Date(`${value.to}T00:00:00Z`), limit = new Date(from)
  limit.setUTCMonth(limit.getUTCMonth() + 1)
  if (to < from) ctx.addIssue({ code: 'custom', message: 'The end date must not be before the start date.' })
  else if (to > limit) ctx.addIssue({ code: 'custom', message: 'Choose a range of one month or less.' })
})
const ANALYTICS_FIELDS = ['total_calls', 'incoming_calls', 'incoming_answered_calls', 'incoming_missed_calls', 'incoming_answer_rate', 'outgoing_calls', 'outgoing_connected_calls', 'outgoing_not_connected_calls', 'outgoing_connect_rate', 'voicemails_received', 'missed_during_agent_hours', 'missed_after_office_hours', 'missed_abandoned_before_ringing', 'avg_call_duration', 'avg_talk_time', 'avg_ring_time', 'avg_queue_time', 'avg_hold_time', 'avg_wrap_up_time', 'avg_handle_time', 'sla_rate_30sec', 'unique_incoming_calls', 'unique_outgoing_calls', 'avg_post_call_survey_rating'] as const
export type AccountAnalytics = { from: string; to: string; summary: Partial<Record<typeof ANALYTICS_FIELDS[number], number>> }

/** Reads JustCall account analytics (refreshed by JustCall about every 15 minutes). Only known numeric fields are passed on. */
export async function getAccountAnalytics(range: { from: string; to: string }, deps: { env?: Record<string, string | undefined>; fetcher?: typeof fetch } = {}): Promise<AccountAnalytics> {
  const parsed = analyticsRangeSchema.safeParse(range)
  if (!parsed.success) throw new JustCallApiError(parsed.error.issues[0]?.message || 'Invalid date range.', 400)
  const query = new URLSearchParams({ from_date: parsed.data.from, to_date: parsed.data.to })
  const response = await (deps.fetcher || fetch)(`${JUSTCALL_API}/calls/analytics/account?${query}`, {
    headers: { Authorization: authorization(deps.env || process.env), Accept: 'application/json' }, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15_000),
  })
  const payload = await response.json().catch(() => null) as { summary?: Record<string, unknown> } | null
  if (!response.ok) throw new JustCallApiError(errorMessage(response.status), response.status === 401 || response.status >= 500 ? 502 : response.status)
  const summary: AccountAnalytics['summary'] = {}
  for (const field of ANALYTICS_FIELDS) { const value = payload?.summary?.[field]; if (typeof value === 'number' && Number.isFinite(value)) summary[field] = value }
  return { from: parsed.data.from, to: parsed.data.to, summary }
}
