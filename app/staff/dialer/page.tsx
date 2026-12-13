import { redirect } from 'next/navigation'
import { getAssignedWorkspace } from '@/lib/staff-workspace'
import { getStaffSession, staffHome } from '@/lib/staff-auth'
import { SalesDialer } from '@/components/staff/sales-dialer'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Sales Dialer | AUAPW', robots: { index: false } }

export default async function DialerPage({ searchParams }: { searchParams: Promise<{ q?: string | string[]; page?: string | string[] }> }) {
  const staff = await getStaffSession()
  if (!staff) redirect('/staff/login')
  if (staff.accessLevel === 'all' || staff.role !== 'sales_agent') redirect(staffHome(staff.role, staff.accessLevel))
  const params = await searchParams
  const query = typeof params.q === 'string' ? params.q.trim().slice(0, 100) || undefined : undefined
  const page = typeof params.page === 'string' && Number.isSafeInteger(Number(params.page)) && Number(params.page) > 0 ? Number(params.page) : 1
  const workspace = await getAssignedWorkspace(query, page).catch(() => null)
  const customers = (workspace?.customers ?? []).map(c => ({ key: c.key, name: c.name, phone: c.phone, email: c.email }))
  // Keyed by search and page so the selected customer is reset when the list changes.
  return <SalesDialer key={`${query ?? ''}:${page}`} customers={customers} unavailable={!workspace} query={query ?? ''} page={workspace?.page ?? page} hasMore={workspace?.hasMore.customers ?? false} />
}
