import 'server-only'
import { createHash } from 'node:crypto'
import { createElement } from 'react'
import { Text } from '@react-email/components'
import { z } from 'zod'
import { pool } from '@/lib/db'
import { sendReactEmail } from '@/lib/mailer'

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }
export const sendEmailSchema = z.object({
  action: z.literal('send_email'),
  // One id per composed message, reused only when the same draft is retried.
  requestId: z.string().uuid(),
  to: z.string().trim().email().max(200),
  subject: z.string().trim().min(1).max(200).refine(v => !/[\r\n]/.test(v), 'Subject must be one line.'),
  body: z.string().trim().min(1).max(10000),
}).strict()
export const emailKey = (address: string) => address.trim().toLowerCase()

/** Sends one plain email on behalf of a signed-in staff member and logs it. Replies go to the staff member's address. */
export async function sendStaffEmail(input: z.infer<typeof sendEmailSchema>, staff: { email: string }, deps: { client?: Queryable; send?: typeof sendReactEmail } = {}) {
  const client = deps.client || (pool as unknown as Queryable), send = deps.send || sendReactEmail
  const react = createElement('div', null, input.body.split(/\r?\n/).map((line, index) => createElement(Text, { key: index, style: { margin: '0 0 8px', whiteSpace: 'pre-wrap' } }, line || ' ')))
  // The key is scoped to one logical send (requestId), so a retry of the same draft cannot email the customer twice, while a deliberate new send of identical text still goes out.
  const sendKey = `staff-email-${createHash('sha256').update(JSON.stringify([staff.email.toLowerCase(), input.requestId, emailKey(input.to), input.subject, input.body])).digest('hex').slice(0, 48)}`
  const result = await send({ to: input.to, subject: input.subject, react, replyTo: staff.email, tags: [{ name: 'kind', value: 'staff_email' }], logErrors: false, idempotencyKey: sendKey })
  if (!result.ok) throw Object.assign(new Error(result.error === 'RESEND_API_KEY is not set in Vercel' ? 'Email sending is not set up yet (RESEND_API_KEY).' : 'The email was not sent.'), { status: 502 })
  // The email is already accepted by the provider. A history failure must not look like a failed send.
  try { await client.query('INSERT INTO public.crm_staff_emails(to_email,to_key,subject,body,sent_by,provider_id,send_key) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (send_key) DO NOTHING', [input.to, emailKey(input.to), input.subject, input.body, staff.email, result.providerId ?? null, sendKey]) }
  catch { return { id: result.providerId ?? null, logged: false } }
  return { id: result.providerId ?? null, logged: true }
}

export async function readEmailHistory(address: string, client: Queryable = pool as unknown as Queryable) {
  const key = emailKey(address)
  if (!z.string().email().safeParse(key).success) throw Object.assign(new Error('Enter a valid email address.'), { status: 400 })
  const rows = await client.query('SELECT id,to_email,subject,body,sent_by,sent_at FROM public.crm_staff_emails WHERE to_key=$1 ORDER BY sent_at DESC LIMIT 50', [key])
  return { emails: rows.rows }
}
