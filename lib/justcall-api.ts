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
async function call(path: string, body: unknown, deps: { env?: Record<string, string | undefined>; fetcher?: typeof fetch } = {}) {
  const response = await (deps.fetcher || fetch)(`${JUSTCALL_API}${path}`, {
    method: 'POST', headers: { Authorization: authorization(deps.env || process.env), Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body), cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15_000),
  })
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null
  if (!response.ok) {
    // Provider error text is never forwarded to the browser.
    const message = response.status === 401 ? 'JustCall rejected the saved API credentials.' : response.status === 403 ? 'JustCall refused this request (validation or permission).' : response.status === 429 ? 'JustCall rate limit reached. Retry shortly.' : response.status === 400 ? 'JustCall rejected the request fields.' : 'JustCall could not complete the request.'
    throw new JustCallApiError(message, response.status === 401 || response.status >= 500 ? 502 : response.status)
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
