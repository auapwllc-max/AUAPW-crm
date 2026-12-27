'use client'

import { ArrowRight, Eye, EyeOff } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import Image from 'next/image'
import Link from 'next/link'
import { authClient } from '@/lib/auth-client'
import { CREATE_ACCOUNT_MESSAGE, FORGOT_PASSWORD_MESSAGE, MIN_PASSWORD_LENGTH } from '@/lib/customer-account-policy'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

const inputClass = 'h-12 rounded-xl border-neutral-200 bg-neutral-50 px-4 focus-visible:ring-[#f36b21]'
const linkClass = 'font-semibold text-[#d95c19] underline-offset-4 hover:underline'

function AccountCard({ eyebrow, title, intro, children }: { eyebrow: string; title: string; intro: string; children: ReactNode }) {
  return (
    <main className="min-h-svh bg-[#f4f4f2] px-4 py-6 text-[#191919] sm:px-6 sm:py-10">
      <div className="mx-auto flex min-h-[calc(100svh-3rem)] w-full max-w-xl flex-col">
        <header className="flex items-center justify-between gap-4 py-2">
          <Link href="/" className="flex items-center gap-3" aria-label="AUAPW LLC home">
            <span className="flex size-10 items-center justify-center overflow-hidden rounded-xl bg-white ring-1 ring-black/10"><Image src="/auapw-logo.png" alt="AUAPW LLC" width={36} height={36} className="size-9 object-contain" /></span>
            <span className="text-xs font-black leading-tight tracking-[0.12em] sm:text-sm">AUAPW LLC</span>
          </Link>
          <Link href="/" className="text-sm font-medium text-neutral-600 transition hover:text-[#f36b21]">Back to store <ArrowRight className="ml-1 inline size-4" /></Link>
        </header>
        <section className="my-auto rounded-[2rem] border border-black/5 bg-white p-6 shadow-[0_30px_100px_-45px_rgba(0,0,0,0.3)] sm:p-10">
          <p className="text-xs font-bold uppercase tracking-[0.22em] text-[#f36b21]">{eyebrow}</p>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight">{title}</h1>
          <p className="mt-3 text-sm leading-6 text-neutral-500">{intro}</p>
          <div className="mt-8">{children}</div>
        </section>
        <footer className="py-5 text-center text-xs text-neutral-500">© {new Date().getFullYear()} AUAPW LLC</footer>
      </div>
    </main>
  )
}

function Notice({ kind, children }: { kind: 'error' | 'success'; children: ReactNode }) {
  return kind === 'error'
    ? <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{children}</p>
    : <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{children}</p>
}

function SubmitButton({ busy, label }: { busy: boolean; label: string }) {
  return <Button type="submit" disabled={busy} className="h-12 w-full rounded-xl bg-[#f36b21] font-semibold text-white shadow-sm transition hover:bg-[#d95c19] disabled:opacity-60">{busy ? 'Please wait…' : label} <ArrowRight className="ml-2 size-4" /></Button>
}

export function CreateAccountForm() {
  const [email, setEmail] = useState('')
  const [website, setWebsite] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/customer/create-account', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), website }),
      })
      const data = await response.json().catch(() => ({})) as { message?: string; error?: string }
      if (!response.ok) { setError(data.error || 'We could not send the email right now. Please try again later.'); return }
      setSent(true)
    } catch {
      setError('We could not reach the server. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <AccountCard eyebrow="Customer portal" title="Create an account" intro="Enter your email. We will send you a link to set your password. The link works for 72 hours.">
      {sent ? (
        <div className="flex flex-col gap-5">
          <Notice kind="success">{CREATE_ACCOUNT_MESSAGE}</Notice>
          <p className="text-sm text-neutral-500">No email? Check your spam folder, or <button type="button" className={linkClass} onClick={() => setSent(false)}>try again</button>.</p>
        </div>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-5">
          <div className="flex flex-col gap-2"><Label htmlFor="create-email" className="text-sm font-medium">Email address</Label><Input id="create-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={200} autoComplete="email" placeholder="you@example.com" className={inputClass} /></div>
          {/* Honeypot: hidden from people and screen readers; bots tend to fill it. */}
          <div aria-hidden="true" className="absolute -left-[10000px] top-auto h-px w-px overflow-hidden"><label htmlFor="create-website">Website</label><input id="create-website" name="website" type="text" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} /></div>
          {error && <Notice kind="error">{error}</Notice>}
          <SubmitButton busy={busy} label="Email me a link" />
        </form>
      )}
      <p className="mt-7 text-center text-sm text-neutral-500">Already have an account? <Link href="/sign-in" className={linkClass}>Sign in</Link></p>
    </AccountCard>
  )
}

export function ForgotPasswordForm() {
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const result = await authClient.requestPasswordReset({ email: email.trim() })
      if (result.error) {
        setError(result.error.status === 429 ? 'Too many requests. Please wait and try again.' : 'We could not send the email right now. Please try again later.')
        return
      }
      setSent(true)
    } catch {
      setError('We could not reach the server. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <AccountCard eyebrow="Customer portal" title="Forgot your password?" intro="Enter the email for your account. We will send you a link to choose a new password. The link works for 1 hour.">
      {sent ? (
        <Notice kind="success">{FORGOT_PASSWORD_MESSAGE}</Notice>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-5">
          <div className="flex flex-col gap-2"><Label htmlFor="forgot-email" className="text-sm font-medium">Email address</Label><Input id="forgot-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={200} autoComplete="email" placeholder="you@example.com" className={inputClass} /></div>
          {error && <Notice kind="error">{error}</Notice>}
          <SubmitButton busy={busy} label="Email me a reset link" />
        </form>
      )}
      <p className="mt-7 text-center text-sm text-neutral-500">Remembered it? <Link href="/sign-in" className={linkClass}>Sign in</Link></p>
    </AccountCard>
  )
}

export function ResetPasswordForm({ token }: { token: string | null }) {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)

  // Remove the one-time token from the address bar and browser history.
  useEffect(() => { if (token) window.history.replaceState(null, '', '/reset-password') }, [token])

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    if (password.length < MIN_PASSWORD_LENGTH) { setError(`Use at least ${MIN_PASSWORD_LENGTH} characters.`); return }
    if (password !== confirm) { setError('The passwords do not match.'); return }
    setBusy(true)
    try {
      const result = await authClient.resetPassword({ newPassword: password, token: token || '' })
      if (result.error) {
        setError(result.error.status === 429 ? 'Too many requests. Please wait and try again.' : 'This reset link is invalid or has expired. Request a new one.')
        return
      }
      setDone(true)
    } catch {
      setError('We could not reach the server. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  if (!token) {
    return (
      <AccountCard eyebrow="Customer portal" title="Link not valid" intro="This reset link is invalid or has expired.">
        <Link href="/forgot-password" className={linkClass}>Request a new reset link</Link>
      </AccountCard>
    )
  }
  if (done) {
    return (
      <AccountCard eyebrow="Customer portal" title="Password changed" intro="Your password has been updated. For your security, you were signed out on other devices.">
        <Link href="/sign-in" className="inline-flex h-12 w-full items-center justify-center rounded-xl bg-[#f36b21] font-semibold text-white shadow-sm transition hover:bg-[#d95c19]">Sign in <ArrowRight className="ml-2 size-4" /></Link>
      </AccountCard>
    )
  }
  return (
    <AccountCard eyebrow="Customer portal" title="Choose a new password" intro={`Use at least ${MIN_PASSWORD_LENGTH} characters.`}>
      <form onSubmit={submit} className="flex flex-col gap-5">
        <div className="flex flex-col gap-2"><Label htmlFor="new-password" className="text-sm font-medium">New password</Label><div className="relative"><Input id="new-password" type={show ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} required minLength={MIN_PASSWORD_LENGTH} maxLength={128} autoComplete="new-password" placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`} className={`${inputClass} pr-12`} /><button type="button" aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show} onClick={() => setShow((value) => !value)} className="absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-neutral-500 transition hover:bg-neutral-200 hover:text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f36b21]">{show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}</button></div></div>
        <div className="flex flex-col gap-2"><Label htmlFor="confirm-password" className="text-sm font-medium">Confirm new password</Label><Input id="confirm-password" type={show ? 'text' : 'password'} value={confirm} onChange={(e) => setConfirm(e.target.value)} required minLength={MIN_PASSWORD_LENGTH} maxLength={128} autoComplete="new-password" className={inputClass} /></div>
        {error && <Notice kind="error">{error}</Notice>}
        <SubmitButton busy={busy} label="Save new password" />
      </form>
      <p className="mt-7 text-center text-sm text-neutral-500"><Link href="/forgot-password" className={linkClass}>Request a new link</Link></p>
    </AccountCard>
  )
}
