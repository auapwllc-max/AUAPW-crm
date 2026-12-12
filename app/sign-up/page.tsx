export const metadata = { title: 'Accept invitation | AUAPW', robots: { index: false, follow: false }, referrer: 'no-referrer' as const }

import { getSessionCookie } from 'better-auth/cookies'
import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { AuthForm } from '@/components/auth-form'

function safeRedirect(value: string | undefined) {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes(String.fromCharCode(92))) return '/'
  const path = value.split(/[?#]/, 1)[0]
  if (path.split('/').some((part) => part === '.' || part === '..')) return '/'
  return value
}

export default async function SignUpPage({ searchParams }: { searchParams: Promise<{ redirectTo?: string; invite?: string }> }) {
  const params = await searchParams
  const target = safeRedirect(params.redirectTo)
  const requestHeaders = await headers()
  // Loading the verifier is unnecessary for a visitor with no session token.
  // Any present token still goes through the existing full session check.
  const session = getSessionCookie(requestHeaders)
    ? await (await import('@/lib/auth')).auth.api.getSession({ headers: requestHeaders })
    : null
  if (session?.user) redirect(target)
  if (!params.invite || !/^[A-Za-z0-9_-]{43}$/.test(params.invite)) {
    return <main className="mx-auto max-w-lg space-y-4 p-8"><h1 className="text-2xl font-bold">Invitation required</h1><p>New accounts need an emailed invitation link. Enter your email and we will send you one, or ask the store team to invite you.</p><p><a href="/create-account" className="font-semibold underline">Create an account</a></p><p><a href="/sign-in" className="underline">Sign in to an existing account</a> · <a href="/forgot-password" className="underline">Forgot password?</a></p></main>
  }
  return (
    <AuthForm
      mode="sign-up"
      redirectTo={target}
      inviteToken={params.invite}
      googleEnabled={Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET)}
    />
  )
}
