import 'server-only'
import { createHmac } from 'node:crypto'
import { pool } from '@/lib/db'

/**
 * Small Postgres-backed fixed-window limiter for public, unauthenticated
 * endpoints. Keys (emails, IP addresses) are stored only as keyed hashes.
 */
export type RateLimitRule = { bucket: string; key: string; max: number; windowSeconds: number }

const BUCKET = /^[a-z0-9:_-]{1,64}$/

export function rateLimitKeyDigest(bucket: string, key: string) {
  const secret = process.env.BETTER_AUTH_SECRET || process.env.ADMIN_SESSION_SECRET || 'auapw-rate-limit'
  return createHmac('sha256', secret).update(`${bucket}\u0000${key.trim().toLowerCase()}`).digest('hex')
}

async function ensureTable() {
  await pool.query(`CREATE TABLE IF NOT EXISTS public_rate_limits (
    bucket TEXT NOT NULL, key_hash TEXT NOT NULL,
    window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), hits INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (bucket, key_hash)
  )`)
}

/** Records one attempt and returns whether it is within the limit. The single
 * upsert is atomic, so concurrent requests cannot all pass a stale count. */
export async function consumeRateLimit({ bucket, key, max, windowSeconds }: RateLimitRule): Promise<boolean> {
  if (!BUCKET.test(bucket) || !Number.isInteger(max) || max < 1 || !Number.isInteger(windowSeconds) || windowSeconds < 1) {
    throw new Error('Invalid rate limit rule')
  }
  await ensureTable()
  const result = await pool.query(`INSERT INTO public_rate_limits AS r (bucket, key_hash, window_started_at, hits)
    VALUES ($1, $2, NOW(), 1)
    ON CONFLICT (bucket, key_hash) DO UPDATE SET
      hits = CASE WHEN r.window_started_at <= NOW() - make_interval(secs => $3) THEN 1 ELSE r.hits + 1 END,
      window_started_at = CASE WHEN r.window_started_at <= NOW() - make_interval(secs => $3) THEN NOW() ELSE r.window_started_at END
    RETURNING hits`, [bucket, rateLimitKeyDigest(bucket, key), windowSeconds])
  if (Math.random() < 0.01) {
    await pool.query(`DELETE FROM public_rate_limits WHERE window_started_at < NOW() - interval '2 days'`).catch(() => undefined)
  }
  return Number(result.rows[0]?.hits) <= max
}

/** Client address set by the hosting edge. Only headers that the active host
 * overwrites are trusted: a header the host passes through untouched (such as
 * Netlify's header on Vercel) could be spoofed to get a fresh bucket on every
 * request. Falls back to a shared key so a missing header is still limited. */
export function clientIpFromHeaders(headers: Pick<Headers, 'get'>, env: Record<string, string | undefined> = process.env) {
  const candidates = env.NETLIFY
    ? [headers.get('x-nf-client-connection-ip')]
    : [
        headers.get('x-vercel-forwarded-for')?.split(',')[0],
        headers.get('x-real-ip'),
        headers.get('x-forwarded-for')?.split(',')[0],
      ]
  for (const value of candidates) {
    const ip = value?.trim()
    if (ip && ip.length <= 64 && /^[0-9a-fA-F:.]+$/.test(ip)) return ip
  }
  return 'unknown'
}
