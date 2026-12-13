'use client'

import Link from 'next/link'
import { useState } from 'react'
import { Phone } from 'lucide-react'
import { JustCallPanel } from '@/components/admin/justcall-panel'
import { StaffEmailPanel } from '@/components/admin/staff-email-panel'

export type DialerCustomer = { key: string; name: string; phone: string | null; email: string | null }
const ENDPOINT = '/api/staff/dialer'

export function SalesDialer({ customers, unavailable, query = '', page = 1, hasMore = false }: { customers: DialerCustomer[]; unavailable: boolean; query?: string; page?: number; hasMore?: boolean }) {
  const pageHref = (target: number) => `/staff/dialer?page=${target}${query ? `&q=${encodeURIComponent(query)}` : ''}`
  const [selected, setSelected] = useState<string>(customers[0]?.key ?? '')
  const current = customers.find(customer => customer.key === selected) ?? null
  return (
    <main className="mx-auto max-w-6xl space-y-4 px-5 py-8">
      <h1 className="flex items-center gap-2 text-2xl font-semibold"><Phone className="size-5" aria-hidden="true" />Sales Dialer</h1>
      <p className="text-sm text-muted-foreground">Call, text and email the customers assigned to you. Calls open in your phone or JustCall app; history appears once JustCall reports them.</p>
      <form action="/staff/dialer" className="flex max-w-md gap-2"><input name="q" defaultValue={query} maxLength={100} placeholder="Search name, phone or email" aria-label="Search assigned customers" className="block w-full rounded-lg border border-input bg-background px-3 py-2 text-sm" /><button type="submit" className="rounded-lg border border-border px-3 py-2 text-sm font-medium">Search</button></form>
      {unavailable ? <p role="alert" className="text-sm text-destructive">Your assigned customers are unavailable right now. Try again shortly.</p> : customers.length === 0 ? <p className="text-sm text-muted-foreground">{query ? 'No assigned customers match this search.' : 'No customers are assigned to you yet.'}</p> : (
        <div className="grid gap-4 md:grid-cols-[18rem_1fr]">
          <div className="space-y-2"><ul className="space-y-1" aria-label="Assigned customers">{customers.map(customer => <li key={customer.key}><button type="button" aria-pressed={customer.key === selected} className={`w-full rounded-lg border px-3 py-2 text-left text-sm ${customer.key === selected ? 'border-primary bg-muted' : 'border-border'}`} onClick={() => setSelected(customer.key)}><span className="block font-medium">{customer.name || 'Customer'}</span><span className="block text-xs text-muted-foreground">{customer.phone || customer.email || 'No contact details'}</span></button></li>)}</ul>
          <p className="flex gap-3 text-xs">{page > 1 ? <Link className="text-primary underline" href={pageHref(page - 1)}>Previous page</Link> : null}{hasMore ? <Link className="text-primary underline" href={pageHref(page + 1)}>Next page</Link> : null}</p></div>
          <div className="space-y-4">
            {current?.phone ? <JustCallPanel key={`p-${current.key}`} phone={current.phone} endpoint={ENDPOINT} lineManaged /> : <p className="text-sm text-muted-foreground">This customer has no phone number.</p>}
            {current?.email ? <StaffEmailPanel key={`e-${current.key}`} email={current.email} endpoint={ENDPOINT} /> : null}
          </div>
        </div>
      )}
    </main>
  )
}
