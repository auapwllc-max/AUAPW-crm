import 'server-only'
import { pool } from '@/lib/db'
import type { StaffSession } from '@/lib/staff-auth'

/** True only when the signed-in sales agent has an assigned order or quote with this phone (last ten digits) or email.
 *  Same assignment scope as the sales workspace: an agent can never reach a customer who is not assigned to them. */
export async function staffCanReach(staff: Pick<StaffSession, 'id' | 'role' | 'email'>, target: { phone?: string; email?: string }, client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> } = pool) {
  const key = (target.phone ?? '').replace(/\D/g, '').slice(-10), email = (target.email ?? '').trim().toLowerCase()
  if (key.length < 7 && !email) return false
  const scope = `JOIN public.followup_assignments a ON a.record_id = r.id::text JOIN public.staff_members s ON s.id = a.staff_id
    WHERE a.staff_id=$1 AND s.role=$2 AND s.email=$3 AND s.status='active'`
  const params = [staff.id, staff.role, staff.email, key.length >= 7 ? key : null, email || null]
  const result = await client.query(
    `SELECT 1 FROM public.orders r ${scope} AND a.record_type='order'
       AND (($4::text IS NOT NULL AND right(regexp_replace(coalesce(r.customer_phone,''),'[^0-9]','','g'),10)=$4) OR ($5::text IS NOT NULL AND lower(trim(r.customer_email))=$5))
     UNION ALL
     SELECT 1 FROM public.leads r ${scope} AND a.record_type='quote'
       AND (($4::text IS NOT NULL AND right(regexp_replace(coalesce(r.phone,''),'[^0-9]','','g'),10)=$4) OR ($5::text IS NOT NULL AND lower(trim(r.email))=$5))
     LIMIT 1`, params)
  return result.rows.length > 0
}
