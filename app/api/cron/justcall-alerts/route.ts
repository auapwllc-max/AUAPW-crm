import { createHash, timingSafeEqual } from 'node:crypto'
import { pool } from '@/lib/db'
import { runAlertSweep } from '@/lib/justcall-alerts'

export const dynamic = 'force-dynamic'
export const maxDuration = 60
const digest = (value: string) => createHash('sha256').update(value).digest()
const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret || !timingSafeEqual(digest(request.headers.get('authorization') || ''), digest(`Bearer ${secret}`))) return Response.json({ error: 'Unauthorized' }, { status: 401, headers })
  try { return Response.json(await runAlertSweep(pool as never), { headers }) }
  catch { return Response.json({ error: 'Alert check is unavailable.' }, { status: 503, headers }) }
}
