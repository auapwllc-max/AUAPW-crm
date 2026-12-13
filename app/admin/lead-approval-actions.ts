"use server"

import { revalidatePath } from "next/cache"
import { getAdminSession } from "@/lib/admin-auth"
import { approveLead, setLeadApprovalRequired } from "@/lib/lead-approval"

export async function approveQuoteLead(formData: FormData): Promise<void> {
  const session = await getAdminSession()
  if (!session) return
  const id = Number(formData.get("id"))
  if (!Number.isSafeInteger(id) || id < 1) return
  try { await approveLead(id, session.email) } catch { return }
  revalidatePath("/admin/quotes")
}

export async function setLeadApprovalRule(formData: FormData): Promise<void> {
  const session = await getAdminSession()
  if (!session) return
  try { await setLeadApprovalRequired(formData.get("required") === "on", session.email) } catch { return }
  revalidatePath("/admin/quotes")
}
