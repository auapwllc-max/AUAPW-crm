import "server-only"
import { pool } from "@/lib/db"

export type LeadApprovalState = { available: boolean; required: boolean; approved: Map<string, string> }

const tablesExist = async () => Boolean((await pool.query("SELECT to_regclass('public.lead_review_settings') IS NOT NULL AND to_regclass('public.lead_approvals') IS NOT NULL AS ok")).rows[0]?.ok)

/** Reads the gate and the approval time of each listed lead. Before the migration is run it reports available:false. */
export async function readLeadApprovals(leadIds: string[]): Promise<LeadApprovalState> {
  if (!(await tablesExist())) return { available: false, required: false, approved: new Map() }
  const required = Boolean((await pool.query("SELECT required FROM public.lead_review_settings WHERE id=1")).rows[0]?.required)
  const rows = leadIds.length ? (await pool.query("SELECT lead_id, approved_at FROM public.lead_approvals WHERE lead_id = ANY($1::text[])", [leadIds])).rows : []
  return { available: true, required, approved: new Map(rows.map(row => [String(row.lead_id), new Date(row.approved_at).toISOString()])) }
}

export async function setLeadApprovalRequired(required: boolean, email: string): Promise<void> {
  if (!(await tablesExist())) throw new Error("Lead approval is not set up yet. Run the lead approval migration first.")
  await pool.query("UPDATE public.lead_review_settings SET required=$1, updated_by=$2, updated_at=NOW() WHERE id=1", [required, email])
}

/** Approves one existing lead. Returns false when the lead does not exist. */
export async function approveLead(leadId: number, email: string): Promise<boolean> {
  if (!(await tablesExist())) throw new Error("Lead approval is not set up yet. Run the lead approval migration first.")
  const result = await pool.query(
    `INSERT INTO public.lead_approvals (lead_id, approved_by_email) SELECT l.id::text, $2 FROM public.leads l WHERE l.id=$1
     ON CONFLICT (lead_id) DO NOTHING`, [leadId, email])
  if (result.rowCount) return true
  return Boolean((await pool.query("SELECT 1 FROM public.lead_approvals WHERE lead_id=$1::text", [leadId])).rowCount)
}
