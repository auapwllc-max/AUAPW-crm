import { isSameOriginRequest } from '@/lib/request-origin'
import { getAdminSession } from '@/lib/admin-auth'
import { JustCallApiError, analyticsRangeSchema, getAccountAnalytics, sendSms, sendSmsSchema, syncContactSchema, syncContactToJustCall } from '@/lib/justcall-api'
import { readLiveCalls, readPhoneTimeline } from '@/lib/justcall-store'
import { readEmailHistory, sendEmailSchema, sendStaffEmail } from '@/lib/staff-email'

export const runtime = 'nodejs'
const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
const fail = (error: unknown) => {
  const status = error instanceof JustCallApiError ? error.status : (error as { status?: number })?.status
  return Response.json({ error: error instanceof JustCallApiError || (status && status < 500) ? (error as Error).message : 'JustCall data is unavailable.' }, { status: status && status >= 400 && status < 600 ? status : 503, headers })
}

/** GET ?view=live for the live board, ?view=analytics&from=&to= for JustCall account analytics, or ?phone=... for one contact's call and text history. */
export async function GET(request: Request) {
  try {
    if (!await getAdminSession()) return Response.json({ error: 'Unauthorized' }, { status: 401, headers })
    const url = new URL(request.url)
    if (url.searchParams.get('view') === 'live') return Response.json(await readLiveCalls(), { headers })
    if (url.searchParams.get('view') === 'analytics') {
      const range = analyticsRangeSchema.safeParse({ from: url.searchParams.get('from') ?? '', to: url.searchParams.get('to') ?? '' })
      if (!range.success) return Response.json({ error: range.error.issues[0]?.message || 'Invalid date range.' }, { status: 400, headers })
      return Response.json(await getAccountAnalytics(range.data), { headers })
    }
    const email = url.searchParams.get('email')
    if (email) return Response.json(await readEmailHistory(email.slice(0, 200)), { headers })
    const phone = url.searchParams.get('phone')
    if (!phone || phone.length > 40) return Response.json({ error: 'Choose view=live or provide a phone number.' }, { status: 400, headers })
    return Response.json(await readPhoneTimeline(phone), { headers })
  } catch (error) { return fail(error) }
}

/** POST sends one SMS or pushes one contact to JustCall. Each requires a signed-in administrator and a same-origin request. */
export async function POST(request: Request) {
  try {
    const session = await getAdminSession()
    if (!session) return Response.json({ error: 'Unauthorized' }, { status: 401, headers })
    if (!isSameOriginRequest(request)) return Response.json({ error: 'Invalid origin' }, { status: 403, headers })
    if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return Response.json({ error: 'Send JSON.' }, { status: 415, headers })
    const raw = await request.text()
    if (raw.length > 64000) return Response.json({ error: 'Request is too large.' }, { status: 413, headers })
    let input: unknown
    try { input = JSON.parse(raw) } catch { return Response.json({ error: 'Invalid JSON.' }, { status: 400, headers }) }
    const action = (input as { action?: unknown } | null)?.action
    if (action === 'send_sms') {
      const parsed = sendSmsSchema.safeParse(input)
      if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message || 'Invalid SMS request.' }, { status: 400, headers })
      return Response.json({ ok: true, ...await sendSms(parsed.data) }, { headers })
    }
    if (action === 'send_email') {
      const parsed = sendEmailSchema.safeParse(input)
      if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message || 'Invalid email.' }, { status: 400, headers })
      return Response.json({ ok: true, ...await sendStaffEmail(parsed.data, session) }, { headers })
    }
    if (action === 'sync_contact') {
      const parsed = syncContactSchema.safeParse(input)
      if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message || 'Invalid contact.' }, { status: 400, headers })
      return Response.json({ ok: true, ...await syncContactToJustCall(parsed.data) }, { headers })
    }
    return Response.json({ error: 'Unsupported action.' }, { status: 400, headers })
  } catch (error) { return fail(error) }
}
