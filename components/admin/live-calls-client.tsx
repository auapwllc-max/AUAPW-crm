'use client'

import { useCallback, useEffect, useState } from 'react'
import { PhoneCall, RefreshCw } from 'lucide-react'
import { JustCallAnalytics } from '@/components/admin/justcall-analytics'

type Live = { call_id: string; direction: string | null; contact_number: string | null; contact_name: string | null; agent_name: string | null; live_state: string; updated_at: string; line_name: string | null }
type Today = { agent_id: string | null; agent_name: string | null; calls: number; missed: number; talk_seconds: number }
type Board = { checkedAt: string; live: Live[]; today: Today[]; note: string }
const button = 'inline-flex items-center justify-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50'
const valid = (v: unknown): v is Board => Boolean(v && Array.isArray((v as Board).live) && Array.isArray((v as Board).today) && typeof (v as Board).checkedAt === 'string')

export function LiveCallsClient() {
  const [board, setBoard] = useState<Board | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true)
    try {
      const response = await fetch('/api/admin/justcall?view=live', { cache: 'no-store', signal })
      const body = await response.json().catch(() => null)
      if (!response.ok || !valid(body)) throw new Error((body as { error?: string } | null)?.error || 'Live calls are unavailable.')
      setBoard(body); setError('')
    } catch (cause) { if (!signal?.aborted) setError(cause instanceof Error ? cause.message : 'Live calls are unavailable.') }
    finally { if (!signal?.aborted) setLoading(false) }
  }, [])
  useEffect(() => {
    const controller = new AbortController(); void load(controller.signal)
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(controller.signal) }, 15_000)
    return () => { controller.abort(); clearInterval(timer) }
  }, [load])
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">Refreshes every 15 seconds while this tab is visible.</p>
        <button type="button" className={button} disabled={loading} onClick={() => void load()}><RefreshCw className="size-4" aria-hidden="true" />Refresh</button>
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <section aria-labelledby="live-now" className="space-y-2">
        <h2 id="live-now" className="flex items-center gap-2 text-lg font-semibold"><PhoneCall className="size-5" aria-hidden="true" />On a call now</h2>
        {!board ? <p role="status" className="text-sm text-muted-foreground">Loading…</p> : board.live.length === 0 ? <p className="text-sm text-muted-foreground">No calls in progress.</p> : (
          <ul className="grid gap-2 sm:grid-cols-2">{board.live.map(call => <li key={call.call_id} className="rounded-lg border border-border p-3 text-sm">
            <p className="font-medium">{call.agent_name ?? 'Unassigned'} · {call.live_state === 'ringing' ? 'Ringing' : 'Talking'}</p>
            <p className="text-muted-foreground">{call.direction ?? 'Call'} · {call.contact_name || call.contact_number || 'Unknown caller'}{call.line_name ? ` · ${call.line_name}` : ''}</p>
            <p className="text-xs text-muted-foreground">Last update {new Date(call.updated_at).toLocaleTimeString()}</p>
          </li>)}</ul>
        )}
      </section>
      <section aria-labelledby="live-today" className="space-y-2">
        <h2 id="live-today" className="text-lg font-semibold">Today by agent</h2>
        {board && board.today.length === 0 ? <p className="text-sm text-muted-foreground">No calls received today yet.</p> : board ? (
          <table className="w-full text-left text-sm"><thead><tr className="border-b border-border"><th className="p-2">Agent</th><th className="p-2">Calls</th><th className="p-2">Missed</th><th className="p-2">Talk time</th></tr></thead>
            <tbody>{board.today.map(row => <tr key={row.agent_id ?? 'none'} className="border-b border-border"><td className="p-2">{row.agent_name ?? 'Unassigned'}</td><td className="p-2">{row.calls}</td><td className="p-2">{row.missed}</td><td className="p-2">{Math.floor(row.talk_seconds / 60)} min</td></tr>)}</tbody></table>
        ) : null}
      </section>
      <JustCallAnalytics />
      {board ? <p className="text-xs text-muted-foreground">{board.note}</p> : null}
    </div>
  )
}
