import { parseEnvelope, verifyWebhookSignature } from '@/lib/justcall-webhook'
import { storeWebhookEvent } from '@/lib/justcall-store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const MAX_BYTES = 1_000_000
const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }

/** JustCall delivers call and SMS events here as signed JSON (headers x-justcall-signature, -signature-version, -request-timestamp).
 * Responses: 200 `{ok,result}` stored/duplicate/ignored; 400 malformed; 401 bad, stale or mis-addressed signature; 413 too large; 503 not configured or storage failed (JustCall retries).
 * JustCall delivers call and SMS events here. Subscribe this exact URL in JustCall > APIs and Webhooks > Webhook Settings. */
export async function POST(request: Request) {
  const secret = process.env.JUSTCALL_API_SECRET
  if (!secret) return Response.json({ error: 'JustCall is not configured.' }, { status: 503, headers })
  if (Number(request.headers.get('content-length')) > MAX_BYTES) return Response.json({ error: 'Request is too large.' }, { status: 413, headers })
  // Read the stream with a hard cap so an oversized or length-less body is never fully buffered before signature checks.
  const reader = request.body?.getReader(), decoder = new TextDecoder()
  let raw = '', bytes = 0
  if (reader) for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > MAX_BYTES) { await reader.cancel(); return Response.json({ error: 'Request is too large.' }, { status: 413, headers }) }
    raw += decoder.decode(value, { stream: true })
  }
  raw += decoder.decode()
  const envelope = parseEnvelope(raw)
  if (!envelope) return Response.json({ error: 'Invalid event.' }, { status: 400, headers })
  const maxAge = Number(process.env.JUSTCALL_WEBHOOK_MAX_AGE_SECONDS)
  if (!verifyWebhookSignature(secret, request.headers, envelope, { maxAgeSeconds: Number.isFinite(maxAge) ? maxAge : undefined })) return Response.json({ error: 'Invalid signature.' }, { status: 401, headers })
  // Optional pin: the signed webhook_url must be the address this app registered with JustCall.
  const expectedUrl = process.env.JUSTCALL_WEBHOOK_URL?.trim()
  if (expectedUrl && envelope.webhook_url !== expectedUrl) return Response.json({ error: 'Unexpected webhook address.' }, { status: 401, headers })
  try {
    const result = await storeWebhookEvent(envelope)
    return Response.json({ ok: true, result }, { headers })
  } catch (error) {
    console.error('[justcall] webhook storage failed', error instanceof Error ? error.message : 'unknown error')
    // A 5xx makes JustCall retry the delivery instead of losing the event.
    return Response.json({ error: 'Event could not be stored.' }, { status: 503, headers })
  }
}
