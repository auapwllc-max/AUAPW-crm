export const metadata = { title: 'Reset password | AUAPW LLC', robots: { index: false, follow: false }, referrer: 'no-referrer' as const }

import { ResetPasswordForm } from '@/components/account-email-forms'

// Better Auth reset tokens are short random IDs; anything else is treated as invalid.
const TOKEN = /^[A-Za-z0-9_-]{16,128}$/

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string | string[]; error?: string | string[] }> }) {
  const params = await searchParams
  const token = typeof params.token === 'string' && !params.error && TOKEN.test(params.token) ? params.token : null
  return <ResetPasswordForm token={token} />
}
