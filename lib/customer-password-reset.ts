import 'server-only'
import { createElement } from 'react'
import { after } from 'next/server'
import CustomerPasswordResetEmail from '@/emails/customer-password-reset'
import { sendReactEmail } from '@/lib/mailer'
import { accountEmailSender, accountLinkOrigin } from '@/lib/email-sender'
import { clientIpFromHeaders, consumeRateLimit } from '@/lib/rate-limit'
import { PASSWORD_RESET_EXPIRES_SECONDS, PASSWORD_RESET_LIMITS } from '@/lib/customer-account-policy'

type ResetData = { user: { email: string }; token: string }

async function deliver({ user, token }: ResetData, request?: Request) {
  const from = accountEmailSender()
  const origin = accountLinkOrigin()
  if (!process.env.RESEND_API_KEY || !from || !origin) {
    console.error('[customer-password-reset] account email is not configured; reset email not sent')
    return
  }
  // Better Auth has already answered the caller generically; limits here only
  // stop one inbox from being flooded. Nothing is reported back.
  const ip = request ? clientIpFromHeaders(request.headers) : 'unknown'
  if (!await consumeRateLimit({ ...PASSWORD_RESET_LIMITS.perIp, key: ip })) return
  if (!await consumeRateLimit({ ...PASSWORD_RESET_LIMITS.perEmail, key: user.email })) return
  const link = new URL('/reset-password', origin)
  link.searchParams.set('token', token)
  const result = await sendReactEmail({
    from,
    to: [user.email],
    subject: 'Reset your AUAPW LLC password',
    react: createElement(CustomerPasswordResetEmail, {
      resetUrl: link.toString(),
      expiresMinutes: Math.round(PASSWORD_RESET_EXPIRES_SECONDS / 60),
      siteUrl: origin,
    }),
    // The email holds a credential link; keep provider text out of logs.
    logErrors: false,
  })
  if (!result.ok) console.error('[customer-password-reset] reset email was not accepted by the provider')
}

/** Better Auth `sendResetPassword` handler. Never throws, and sends after the
 * response when possible so existing and unknown emails answer in similar time. */
export async function sendCustomerPasswordResetEmail(data: ResetData, request?: Request) {
  const task = () => deliver(data, request).catch(() => {
    console.error('[customer-password-reset] reset email could not be sent')
  })
  try {
    after(task)
  } catch {
    // Outside a Next.js request scope: run inline.
    await task()
  }
}
