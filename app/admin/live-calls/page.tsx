import { redirect } from 'next/navigation'
import { getAdminSession } from '@/lib/admin-auth'
import { LiveCallsClient } from '@/components/admin/live-calls-client'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Live calls | AUAPW Admin', robots: { index: false, follow: false } }

export default async function LiveCallsPage() {
  if (!(await getAdminSession())) redirect('/admin/login')
  return <main className="mx-auto max-w-5xl space-y-4 p-4"><h1 className="text-2xl font-bold">Live calls</h1><LiveCallsClient /></main>
}
