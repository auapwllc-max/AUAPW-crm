'use client'

import { useCallback, useEffect, useState } from 'react'
import { MessageSquare, Phone, PhoneIncoming, PhoneOutgoing, RefreshCw, Send } from 'lucide-react'

type CallRow = { call_id: string; direction: string | null; agent_name: string | null; started_at: string | null; call_type: string | null; disposition: string | null; notes: string | null; recording_url: string | null; voicemail_transcription: string | null; duration_seconds: number | string | null; ai_summary: string | null; ai_sentiment: string | null; line_number: string | null; live_state: string }
type MessageRow = { message_key: string; medium: string; direction: string | null; body: string | null; delivery_status: string | null; sent_at: string | null; agent_name: string | null; line_number: string | null; is_mms: boolean; media_urls?: unknown }
type Timeline = { calls: CallRow[]; messages: MessageRow[] }

const button = 'inline-flex items-center justify-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50'
const when = (value: string | null) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : '—'
const seconds = (value: number | string | null) => { const n = Number(value); return Number.isFinite(n) && n > 0 ? `${Math.floor(n / 60)}m ${Math.round(n % 60)}s` : '—' }
function toE164(value: string | null | undefined) {
  const digits = (value ?? '').replace(/\D/g, '')
  // An explicit leading + already carries the country code, so it is never given a US prefix.
  if ((value ?? '').trim().startsWith('+')) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : ''
  if (digits.length === 10) return `+1${digits}`
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`
  return digits.length >= 8 && digits.length <= 15 && (value ?? '').trim().startsWith('+') ? `+${digits}` : ''
}
function valid(value: unknown): value is Timeline {
  const data = value as Timeline | null
  return Boolean(data && Array.isArray(data.calls) && Array.isArray(data.messages))
}
/** Only an https recording link is ever opened from provider data. */
const mediaLinks = (value: unknown): string[] => Array.isArray(value) ? value.map(item => safeRecording(typeof item === 'string' ? item : null)).filter((u): u is string => Boolean(u)).slice(0, 10) : []
const safeRecording = (value: string | null) => { try { const url = new URL(value ?? ''); return url.protocol === 'https:' ? url.href : null } catch { return null } }

export function JustCallPanel({ phone, endpoint = '/api/admin/justcall', lineManaged = false }: { phone: string; endpoint?: string; lineManaged?: boolean }) {
  const [data, setData] = useState<Timeline | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [text, setText] = useState('')
  const [line, setLine] = useState('')
  const [sending, setSending] = useState(false)
  const [notice, setNotice] = useState('')
  const target = toE164(phone)

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true); setError('')
    try {
      const response = await fetch(`${endpoint}?phone=${encodeURIComponent(phone)}`, { cache: 'no-store', signal })
      const body = await response.json().catch(() => null)
      if (!response.ok || !valid(body)) throw new Error((body as { error?: string } | null)?.error || 'Call history is unavailable.')
      setData(body)
      const known = body.calls.find(c => c.line_number)?.line_number ?? body.messages.find(m => m.line_number)?.line_number
      setLine(current => current || toE164(known ? `+${known.replace(/\D/g, '')}` : ''))
    } catch (cause) { if (!signal?.aborted) { setData(null); setError(cause instanceof Error ? cause.message : 'Call history is unavailable.') } }
    finally { if (!signal?.aborted) setLoading(false) }
  }, [phone, endpoint])
  useEffect(() => { const controller = new AbortController(); void load(controller.signal); return () => controller.abort() }, [load])

  async function send() {
    setNotice(''); setSending(true)
    try {
      const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'send_sms', contactNumber: target, justcallNumber: lineManaged ? '+10000000000' : toE164(line), body: text }) })
      const body = await response.json().catch(() => null)
      if (!response.ok) throw new Error(body?.error || 'The text was not sent.')
      setText(''); setNotice('Text accepted by JustCall. It appears below when JustCall confirms it.')
    } catch (cause) { setNotice(cause instanceof Error ? cause.message : 'The text was not sent.') }
    finally { setSending(false) }
  }

  return (
    <section aria-labelledby="justcall-heading" className="space-y-3 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="justcall-heading" className="flex items-center gap-2 text-sm font-semibold"><Phone className="size-4" aria-hidden="true" />Calls and texts (JustCall)</h3>
        <div className="flex gap-2">
          {target ? <a href={`tel:${target}`} className={button}><Phone className="size-4" aria-hidden="true" />Call</a> : null}
          <button type="button" className={button} disabled={loading} onClick={() => void load()}><RefreshCw className="size-4" aria-hidden="true" />Refresh</button>
        </div>
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : loading && !data ? <p role="status" className="text-sm text-muted-foreground">Loading call history…</p> : data ? (
        <>
          {data.calls.length === 0 && data.messages.length === 0 ? <p className="text-sm text-muted-foreground">No JustCall calls or texts have been received for this number yet. History starts when the webhook is connected.</p> : null}
          <ul className="space-y-2">
            {data.calls.map(call => {
              const Icon = /out/i.test(call.direction ?? '') ? PhoneOutgoing : PhoneIncoming, recording = safeRecording(call.recording_url)
              return <li key={call.call_id} className="rounded border border-border p-2 text-sm">
                <p className="flex flex-wrap items-center gap-2 font-medium"><Icon className="size-4" aria-hidden="true" />{call.direction ?? 'Call'} · {call.call_type ?? 'unknown'}{call.live_state !== 'ended' ? <span className="rounded bg-amber-100 px-2 text-xs text-amber-900">{call.live_state === 'ringing' ? 'Ringing' : 'On call'}</span> : null}</p>
                <p className="text-xs text-muted-foreground">{when(call.started_at)} · {call.agent_name ?? 'No agent'} · {seconds(call.duration_seconds)}{call.disposition ? ` · ${call.disposition}` : ''}</p>
                {call.ai_summary ? <p className="mt-1"><strong>AI summary:</strong> {call.ai_summary}{call.ai_sentiment ? ` (${call.ai_sentiment})` : ''}</p> : null}
                {call.notes ? <p className="mt-1 text-muted-foreground">Notes: {call.notes}</p> : null}
                {call.voicemail_transcription ? <p className="mt-1 text-muted-foreground">Voicemail: {call.voicemail_transcription}</p> : null}
                {recording ? <a href={recording} target="_blank" rel="noreferrer" className="mt-1 inline-block text-xs text-primary underline">Open recording</a> : null}
              </li>
            })}
            {data.messages.map(message => <li key={message.message_key} className="rounded border border-border p-2 text-sm">
              <p className="flex items-center gap-2 font-medium"><MessageSquare className="size-4" aria-hidden="true" />{message.direction ?? 'Text'} {message.medium === 'whatsapp' ? 'WhatsApp' : message.is_mms ? 'MMS' : 'SMS'}</p>
              <p className="text-xs text-muted-foreground">{when(message.sent_at)} · {message.agent_name ?? 'No agent'}{message.delivery_status ? ` · ${message.delivery_status}` : ''}</p>
              {message.body ? <p className="mt-1 whitespace-pre-wrap break-words">{message.body}</p> : null}
              {mediaLinks(message.media_urls).map((href, index) => <a key={href} href={href} target="_blank" rel="noreferrer" className="mt-1 mr-3 inline-block text-xs text-primary underline">Open attachment {index + 1}</a>)}
            </li>)}
          </ul>
        </>
      ) : null}
      <div className="space-y-2 border-t border-border pt-3">
        {lineManaged ? <p className="text-xs font-medium">Texts go out from the company sales line.</p> : <label className="block text-xs font-medium">Send a text from JustCall line<input className="mt-1 block w-full rounded-lg border border-input bg-background px-3 py-2 text-sm" value={line} maxLength={20} placeholder="+12135550199" onChange={event => setLine(event.target.value)} /></label>}
        <label className="block text-xs font-medium">Message{target ? ` to ${target}` : ''}<textarea className="mt-1 block w-full rounded-lg border border-input bg-background px-3 py-2 text-sm" rows={3} maxLength={1600} value={text} onChange={event => setText(event.target.value)} /></label>
        {!target ? <p className="text-xs text-muted-foreground">This phone number needs a country code (for example +1…) before a text can be sent.</p> : null}
        <button type="button" className={button} disabled={sending || !target || (!lineManaged && !toE164(line)) || !text.trim()} onClick={() => void send()}><Send className="size-4" aria-hidden="true" />{sending ? 'Sending…' : 'Send text'}</button>
        {notice ? <p role="status" className="text-xs text-muted-foreground">{notice}</p> : null}
      </div>
    </section>
  )
}
