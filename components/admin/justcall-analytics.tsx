'use client'

import { useCallback, useEffect, useState } from 'react'
import { BarChart3, RefreshCw } from 'lucide-react'

type Summary = Record<string, number | undefined>
type Analytics = { from: string; to: string; summary: Summary }
const button = 'inline-flex items-center justify-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50'
const input = 'rounded-lg border border-input bg-background px-3 py-2 text-sm'
const day = (offset: number) => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const seconds = (v?: number) => v === undefined ? '—' : v >= 60 ? `${Math.floor(v / 60)}m ${Math.round(v % 60)}s` : `${Math.round(v)}s`
const count = (v?: number) => v === undefined ? '—' : String(Math.round(v))
const percent = (v?: number) => v === undefined ? '—' : `${Math.round(v * 10) / 10}%`
const valid = (v: unknown): v is Analytics => Boolean(v && typeof (v as Analytics).from === 'string' && (v as Analytics).summary && typeof (v as Analytics).summary === 'object')

/** JustCall account analytics for a date range of up to one month. JustCall refreshes these about every 15 minutes. */
export function JustCallAnalytics() {
  const [from, setFrom] = useState(() => day(-6))
  const [to, setTo] = useState(() => day(0))
  const [data, setData] = useState<Analytics | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true)
    try {
      const response = await fetch(`/api/admin/justcall?view=analytics&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, { cache: 'no-store', signal })
      const body = await response.json().catch(() => null)
      if (!response.ok || !valid(body)) throw new Error((body as { error?: string } | null)?.error || 'Analytics are unavailable.')
      setData(body); setError('')
    } catch (cause) { if (!signal?.aborted) { setData(null); setError(cause instanceof Error ? cause.message : 'Analytics are unavailable.') } }
    finally { if (!signal?.aborted) setLoading(false) }
  }, [from, to])
  useEffect(() => { const controller = new AbortController(); void load(controller.signal); return () => controller.abort() }, [load])
  const s = data?.summary
  const tiles: [string, string][] = s ? [
    ['Total calls', count(s.total_calls)], ['Incoming', count(s.incoming_calls)], ['Answer rate', percent(s.incoming_answer_rate)], ['Missed', count(s.incoming_missed_calls)],
    ['Outgoing', count(s.outgoing_calls)], ['Connect rate', percent(s.outgoing_connect_rate)], ['Voicemails', count(s.voicemails_received)], ['Answered in 30s', percent(s.sla_rate_30sec)],
    ['Avg talk time', seconds(s.avg_talk_time)], ['Avg ring time', seconds(s.avg_ring_time)], ['Avg queue time', seconds(s.avg_queue_time)], ['Avg handle time', seconds(s.avg_handle_time)],
  ] : []
  return (
    <section aria-labelledby="account-analytics" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id="account-analytics" className="flex items-center gap-2 text-lg font-semibold"><BarChart3 className="size-5" aria-hidden="true" />Account analytics</h2>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs font-medium">From<input type="date" className={`${input} mt-1 block`} value={from} max={to} onChange={event => event.target.value && setFrom(event.target.value)} /></label>
          <label className="text-xs font-medium">To<input type="date" className={`${input} mt-1 block`} value={to} min={from} onChange={event => event.target.value && setTo(event.target.value)} /></label>
          <button type="button" className={button} disabled={loading} onClick={() => void load()}><RefreshCw className="size-4" aria-hidden="true" />Refresh</button>
        </div>
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {loading && !data ? <p role="status" className="text-sm text-muted-foreground">Loading…</p> : null}
      {tiles.length ? <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">{tiles.map(([label, value]) => <div key={label} className="rounded-lg border border-border p-3"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-xl font-semibold">{value}</dd></div>)}</dl> : null}
      <p className="text-xs text-muted-foreground">One month at most per range. JustCall refreshes these figures about every 15 minutes, and "answered in 30s" uses its default 30-second threshold.</p>
    </section>
  )
}
