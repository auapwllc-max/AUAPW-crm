import { sendSms } from '@/lib/justcall-api'

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }> }
type Env = Record<string, string | undefined>
/** A claim only holds an event for this long. If a sweep dies before its text is confirmed, the next sweep after the lease picks the event up again. */
const CLAIM_MINUTES = 15
const E164 = /^\+[1-9]\d{6,14}$/
export type AlertEvent = { key: string; kind: 'missed' | 'voicemail' | 'unanswered_text'; who: string }

/** Finds events that need the owner's attention. Pure reads; nothing is marked as alerted here. Already-alerted events are excluded before the limit, so they never crowd out new ones. Texts are looked up over the lookback plus the quiet period, so one that was too recent for the last sweep is still eligible for the next; alert keys prevent repeats. */
export async function findAlertEvents(client: Queryable, lookbackHours: number, quietMinutes = 15): Promise<AlertEvent[]> {
  const calls = await client.query(
    `SELECT call_id, contact_name, contact_number, call_type, voicemail_transcription FROM public.justcall_calls
     WHERE live_state='ended' AND coalesce(started_at,created_at) > NOW() - make_interval(hours => $1::int)
       AND (call_type='missed' OR call_type='voicemail' OR voicemail_transcription IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM public.justcall_alerts_sent x WHERE x.alert_key = 'call:' || justcall_calls.call_id AND (x.delivered_at IS NOT NULL OR x.sent_at > NOW() - make_interval(mins => ${CLAIM_MINUTES})))
     ORDER BY coalesce(started_at,created_at) DESC LIMIT 500`, [lookbackHours])
  const texts = await client.query(
    `SELECT m.message_key, m.contact_name, m.contact_number FROM public.justcall_messages m
     WHERE m.medium='sms' AND lower(coalesce(m.direction,'')) IN ('incoming','inbound')
       AND m.sent_at > NOW() - make_interval(mins => $1::int * 60 + $2::int) AND m.sent_at < NOW() - make_interval(mins => $2::int)
       AND NOT EXISTS (SELECT 1 FROM public.justcall_messages o WHERE o.phone_key=m.phone_key AND lower(coalesce(o.direction,'')) IN ('outgoing','outbound') AND lower(coalesce(o.delivery_status,'')) NOT IN ('failed','undelivered') AND o.sent_at > m.sent_at)
       AND NOT EXISTS (SELECT 1 FROM public.justcall_alerts_sent x WHERE x.alert_key = 'text:' || m.message_key AND (x.delivered_at IS NOT NULL OR x.sent_at > NOW() - make_interval(mins => ${CLAIM_MINUTES})))
     ORDER BY m.sent_at DESC LIMIT 500`, [lookbackHours, quietMinutes])
  const label = (name: unknown, number: unknown) => String(name || number || 'unknown caller').slice(0, 40)
  return [
    ...calls.rows.map(r => ({ key: `call:${r.call_id}`, kind: (r.call_type === 'voicemail' || r.voicemail_transcription ? 'voicemail' : 'missed') as AlertEvent['kind'], who: label(r.contact_name, r.contact_number) })),
    ...texts.rows.map(r => ({ key: `text:${r.message_key}`, kind: 'unanswered_text' as const, who: label(r.contact_name, r.contact_number) })),
  ]
}

export function composeAlert(events: AlertEvent[]) {
  const count = (kind: AlertEvent['kind']) => events.filter(e => e.kind === kind).length
  const parts = [[count('missed'), 'missed call'], [count('voicemail'), 'voicemail'], [count('unanswered_text'), 'unanswered text']]
    .filter(([n]) => n as number > 0).map(([n, word]) => `${n} ${word}${n === 1 ? '' : 's'}`)
  const names = [...new Set(events.map(e => e.who))].slice(0, 3).join(', ')
  return `AUAPW alert: ${parts.join(', ')}. From: ${names}${new Set(events.map(e => e.who)).size > 3 ? ' and others' : ''}.`.slice(0, 600)
}

/** Texts the owner from the AI line about new missed calls, voicemails and unanswered texts.
 *  Disabled unless JUSTCALL_AI_LINE and JUSTCALL_ALERT_TO are set. Each event is claimed for a short lease before sending,
 *  marked delivered once a text is accepted, and released if every text fails. A sweep that dies mid-send leaves only an expiring claim, so the next sweep retries it. */
export async function runAlertSweep(client: Queryable, deps: { env?: Env; send?: typeof sendSms } = {}) {
  const env = deps.env || process.env, send = deps.send || sendSms
  const line = env.JUSTCALL_AI_LINE?.trim(), recipients = [...new Set((env.JUSTCALL_ALERT_TO || '').split(',').map(v => v.trim()).filter(Boolean))].slice(0, 5)
  if (!line || !recipients.length) return { status: 'disabled' as const, reason: 'Set JUSTCALL_AI_LINE and JUSTCALL_ALERT_TO to turn on alerts.' }
  if (!E164.test(line) || !recipients.every(v => E164.test(v))) return { status: 'disabled' as const, reason: 'JUSTCALL_AI_LINE and every JUSTCALL_ALERT_TO number (comma separated, up to 5) must be in +15551234567 format.' }
  const lookback = Math.min(168, Math.max(1, Number.parseInt(env.JUSTCALL_ALERT_LOOKBACK_HOURS || '24', 10) || 24))
  const found = await findAlertEvents(client, lookback)
  if (!found.length) return { status: 'quiet' as const, alerted: 0 }
  const claimed = await client.query(`INSERT INTO public.justcall_alerts_sent(alert_key) SELECT unnest($1::text[])
     ON CONFLICT (alert_key) DO UPDATE SET sent_at = NOW()
     WHERE justcall_alerts_sent.delivered_at IS NULL AND justcall_alerts_sent.sent_at <= NOW() - make_interval(mins => ${CLAIM_MINUTES})
     RETURNING alert_key`, [found.map(e => e.key)])
  const claimedKeys = new Set(claimed.rows.map(r => String(r.alert_key)))
  const fresh = found.filter(e => claimedKeys.has(e.key))
  if (!fresh.length) return { status: 'quiet' as const, alerted: 0 }
  const body = composeAlert(fresh), results = await Promise.allSettled(recipients.map(to => send({ action: 'send_sms', justcallNumber: line, contactNumber: to, body }, { env })))
  const delivered = results.filter(r => r.status === 'fulfilled').length
  // If no recipient got the text, release the events so the next run retries. If any did, keep them claimed so that person is not texted twice.
  if (!delivered) {
    await client.query('DELETE FROM public.justcall_alerts_sent WHERE alert_key = ANY($1::text[])', [fresh.map(e => e.key)])
    const first = results.find(r => r.status === 'rejected') as PromiseRejectedResult | undefined
    return { status: 'send_failed' as const, alerted: 0, error: first?.reason instanceof Error ? first.reason.message : 'Text could not be sent.' }
  }
  // Confirmed: from now on these events are never texted again.
  await client.query('UPDATE public.justcall_alerts_sent SET delivered_at = NOW() WHERE alert_key = ANY($1::text[])', [fresh.map(e => e.key)])
  return { status: 'sent' as const, alerted: fresh.length, recipients: delivered, failedRecipients: recipients.length - delivered }
}
