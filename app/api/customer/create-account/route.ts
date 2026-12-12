import { createElement } from 'react'
import CustomerInviteEmail from '@/emails/customer-invite'
import CustomerAccountExistsEmail from '@/emails/customer-account-exists'
import { createCustomerInvite, customerAccountExists, revokeCustomerInvite } from '@/lib/customer-invites'
import { sendReactEmail } from '@/lib/mailer'
import { accountEmailSender, accountLinkOrigin } from '@/lib/email-sender'
import { clientIpFromHeaders, consumeRateLimit } from '@/lib/rate-limit'
import { isSameOriginRequest } from '@/lib/request-origin'
import { CREATE_ACCOUNT_LIMITS as LIMITS, CREATE_ACCOUNT_MESSAGE, INVITE_EXPIRES_HOURS } from '@/lib/customer-account-policy'
import { z } from 'zod'

const NO_STORE = { 'Cache-Control': 'no-store' }
const json = (body: Record<string, string>, status = 200) => Response.json(body, { status, headers: NO_STORE })

const schema = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  // Honeypot: hidden from people, often filled in by bots.
  website: z.string().max(200).optional(),
})

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return json({ error: 'Invalid origin' }, 403)
  const body = schema.safeParse(await request.json().catch(() => null))
  if (!body.success) return json({ error: 'Enter a valid email address.' }, 400)
  if (body.data.website) return json({ message: CREATE_ACCOUNT_MESSAGE })

  const from = accountEmailSender()
  const origin = accountLinkOrigin()
  if (!process.env.RESEND_API_KEY || !from || !origin) {
    return json({ error: 'Account emails are not available right now. Please try again later.' }, 503)
  }

  const email = body.data.email
  let token: string | undefined
  try {
    if (!await consumeRateLimit({ ...LIMITS.perIp, key: clientIpFromHeaders(request.headers) })) {
      return json({ error: 'Too many requests. Please wait and try again.' }, 429)
    }
    // Over the per-email limit: same answer, no email, so the inbox owner is
    // not flooded and the caller learns nothing.
    if (!await consumeRateLimit({ ...LIMITS.perEmail, key: email })) return json({ message: CREATE_ACCOUNT_MESSAGE })

    let message
    if (await customerAccountExists(email)) {
      message = {
        subject: 'You already have an AUAPW LLC account',
        react: createElement(CustomerAccountExistsEmail, {
          signInUrl: new URL('/sign-in', origin).toString(),
          resetUrl: new URL('/forgot-password', origin).toString(),
          siteUrl: origin,
        }),
      }
    } else {
      token = await createCustomerInvite(email)
      const link = new URL('/sign-up', origin)
      link.searchParams.set('invite', token)
      message = {
        subject: 'Create your AUAPW LLC account',
        react: createElement(CustomerInviteEmail, { inviteUrl: link.toString(), expiresHours: INVITE_EXPIRES_HOURS, siteUrl: origin }),
      }
    }
    const result = await sendReactEmail({ from, to: [email], ...message, logErrors: false })
    if (!result.ok) throw new Error('Provider rejected account email')
    return json({ message: CREATE_ACCOUNT_MESSAGE })
  } catch {
    if (token) await revokeCustomerInvite(token).catch(() => undefined)
    return json({ error: 'We could not send the email right now. Please try again later.' }, 503)
  }
}
