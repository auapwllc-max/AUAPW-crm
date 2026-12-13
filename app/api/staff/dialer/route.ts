import { isSameOriginRequest } from '@/lib/request-origin'
import { getStaffSession } from '@/lib/staff-auth'
import { staffCanReach } from '@/lib/staff-dialer'
import { JustCallApiError, sendSms, sendSmsSchema } from '@/lib/justcall-api'
import { readPhoneTimeline } from '@/lib/justcall-store'
import { readEmailHistory, sendEmailSchema, sendStaffEmail } from '@/lib/staff-email'

export const runtime = 'nodejs'
const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
const deny = () => Response.json({ error: 'This customer is not assigned to you.' }, { status: 403, headers })
const fail = (error: unknown) => {
  const status = error instanceof JustCallApiError ? error.status : (error as { status?: number })?.status
  return Response.json({ error: error instanceof JustCallApiError || (status && status < 500) ? (error as Error).message : 'The dialer is unavailable.' }, { status: status && status >= 400 && status < 600 ? status : 503, headers })
}
/** Sales Dialer for non-admin sales agents. Every request is limited to customers assigned to that agent. */
async function agent() {
  const staff = await getStaffSession()
  return staff && staff.role === 'sales_agent' && staff.accessLevel !== 'all' ? staff : null
}

export async function GET(request: Request) {
  try {
    const staff = await agent()
    if (!staff) return Response.json({ error: 'Unauthorized' }, { status: 401, headers })
    const url = new URL(request.url), phone = url.searchParams.get('phone'), email = url.searchParams.get('email')
    if (email) { if (!await staffCanReach(staff, { email: email.slice(0, 200) })) return deny(); return Response.json(await readEmailHistory(email.slice(0, 200)), { headers }) }
    if (!phone || phone.length > 40) return Response.json({ error: 'Provide a phone number.' }, { status: 400, headers })
    if (!await staffCanReach(staff, { phone })) return deny()
    return Response.json(await readPhoneTimeline(phone), { headers })
  } catch (error) { return fail(error) }
}

export async function POST(request: Request) {
  try {
    const staff = await agent()
    if (!staff) return Response.json({ error: 'Unauthorized' }, { status: 401, headers })
    if (!isSameOriginRequest(request)) return Response.json({ error: 'Invalid origin' }, { status: 403, headers })
    if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return Response.json({ error: 'Send JSON.' }, { status: 415, headers })
    const raw = await request.text()
    if (raw.length > 12000) return Response.json({ error: 'Request is too large.' }, { status: 413, headers })
    let input: unknown
    try { input = JSON.parse(raw) } catch { return Response.json({ error: 'Invalid JSON.' }, { status: 400, headers }) }
    const action = (input as { action?: unknown } | null)?.action
    if (action === 'send_sms') {
      const line = process.env.JUSTCALL_DIALER_LINE?.trim()
      if (!line) return Response.json({ error: 'The company sales line is not set up yet (JUSTCALL_DIALER_LINE).' }, { status: 503, headers })
      const parsed = sendSmsSchema.safeParse({ ...(input as object), justcallNumber: line })
      if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message || 'Invalid text.' }, { status: 400, headers })
      if (!await staffCanReach(staff, { phone: parsed.data.contactNumber })) return deny()
      return Response.json({ ok: true, ...await sendSms(parsed.data) }, { headers })
    }
    if (action === 'send_email') {
      const parsed = sendEmailSchema.safeParse(input)
      if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message || 'Invalid email.' }, { status: 400, headers })
      if (!await staffCanReach(staff, { email: parsed.data.to })) return deny()
      return Response.json({ ok: true, ...await sendStaffEmail(parsed.data, staff) }, { headers })
    }
    return Response.json({ error: 'Unsupported action.' }, { status: 400, headers })
  } catch (error) { return fail(error) }
}
