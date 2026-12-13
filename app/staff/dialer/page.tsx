import { redirect } from 'next/navigation'
import { getAssignedWorkspace } from '@/lib/staff-workspace'
import { getStaffSession, staffHome } from '@/lib/staff-auth'
import { SalesDialer } from '@/components/staff/sales-dialer'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Sales Dialer | AUAPW', robots: { index: false } }

export default async function DialerPage() {
  const staff = await getStaffSession()
  if (!staff) redirect('/staff/login')
  if (staff.accessLevel === 'all' || staff.role !== 'sales_agent') redirect(staffHome(staff.role, staff.accessLevel))
  const workspace = await getAssignedWorkspace().catch(() => null)
  const customers = (workspace?.customers ?? []).map(c => ({ key: c.key, name: c.name, phone: c.phone, email: c.email }))
  return <SalesDialer customers={customers} unavailable={!workspace} />
}
