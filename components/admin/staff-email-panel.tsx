'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Mail, RefreshCw, Send } from 'lucide-react'

type SentEmail = { id: number | string; to_email: string; subject: string; body: string; sent_by: string; sent_at: string }
const button = 'inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-medium disabled:opacity-50'
const when = (value: string) => { const d = new Date(value); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString() }

export function StaffEmailPanel({ email, endpoint = '/api/admin/justcall' }: { email: string; endpoint?: string }) {
  const [emails, setEmails] = useState<SentEmail[]>([])
  const [error, setError] = useState('')
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [sending, setSending] = useState(false)
  const [notice, setNotice] = useState('')
  // Kept until a send succeeds, so retrying the same draft reuses it and a new draft gets a fresh one.
  const requestId = useRef<string | null>(null)

  const load = useCallback(async (signal?: AbortSignal) => {
    setError('')
    try {
      const response = await fetch(`${endpoint}?email=${encodeURIComponent(email)}`, { cache: 'no-store', signal })
      const data = await response.json().catch(() => null)
      if (!response.ok || !Array.isArray(data?.emails)) throw new Error(data?.error || 'Email history is unavailable.')
      setEmails(data.emails)
    } catch (cause) { if (!signal?.aborted) setError(cause instanceof Error ? cause.message : 'Email history is unavailable.') }
  }, [email, endpoint])
  useEffect(() => { const controller = new AbortController(); void load(controller.signal); return () => controller.abort() }, [load])

  async function send() {
    setNotice(''); setSending(true)
    if (!requestId.current) requestId.current = crypto.randomUUID()
    try {
      const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'send_email', requestId: requestId.current, to: email, subject, body }) })
      const data = await response.json().catch(() => null)
      if (!response.ok) throw new Error(data?.error || 'The email was not sent.')
      requestId.current = null; setSubject(''); setBody(''); setNotice(data?.logged === false ? 'Email sent, but it could not be saved to this history. Do not send it again.' : 'Email sent. Replies go to your own address.'); void load()
    } catch (cause) { setNotice(cause instanceof Error ? cause.message : 'The email was not sent.') }
    finally { setSending(false) }
  }

  return (
    <section aria-labelledby="staff-email-heading" className="space-y-3 rounded-lg border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 id="staff-email-heading" className="flex items-center gap-2 text-sm font-semibold"><Mail className="size-4" aria-hidden="true" />Email</h3>
        <button type="button" className={button} onClick={() => void load()}><RefreshCw className="size-4" aria-hidden="true" />Refresh</button>
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <ul className="space-y-2">{emails.map(item => <li key={String(item.id)} className="rounded border border-border p-2 text-sm"><p className="font-medium">{item.subject}</p><p className="text-xs text-muted-foreground">{when(item.sent_at)} · sent by {item.sent_by}</p><p className="mt-1 whitespace-pre-wrap break-words">{item.body}</p></li>)}</ul>
      {!error && emails.length === 0 ? <p className="text-sm text-muted-foreground">No emails sent to this address from the CRM yet. Replies are not shown here.</p> : null}
      <div className="space-y-2 border-t border-border pt-3">
        <label className="block text-xs font-medium">Subject<input className="mt-1 block w-full rounded-lg border border-input bg-background px-3 py-2 text-sm" value={subject} maxLength={200} onChange={event => setSubject(event.target.value)} /></label>
        <label className="block text-xs font-medium">Message to {email}<textarea className="mt-1 block w-full rounded-lg border border-input bg-background px-3 py-2 text-sm" rows={5} maxLength={10000} value={body} onChange={event => setBody(event.target.value)} /></label>
        <button type="button" className={button} disabled={sending || !subject.trim() || !body.trim()} onClick={() => void send()}><Send className="size-4" aria-hidden="true" />{sending ? 'Sending…' : 'Send email'}</button>
        {notice ? <p role="status" className="text-xs text-muted-foreground">{notice}</p> : null}
      </div>
    </section>
  )
}
