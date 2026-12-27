'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { ArrowRight, CarFront, FileText, X } from 'lucide-react'
import {
  REMEMBERED_VEHICLE_KEY,
  parseRememberedVehicle,
  toRememberedVehicle,
  type CustomerVehicle,
  type RememberedVehicle,
} from '@/lib/customer-vehicle'

const plate =
  'relative isolate overflow-hidden rounded-2xl border-2 border-[#9aa2ab] bg-[#15181c] text-white shadow-[0_0_0_1px_#05070a,0_18px_40px_-18px_rgba(0,0,0,.8)] ' +
  'bg-[repeating-linear-gradient(90deg,rgba(255,255,255,.03)_0_1px,rgba(0,0,0,.06)_1px_3px),linear-gradient(135deg,#3a4047,#171a1e_55%,#2b3036)]'
const chrome =
  'bg-[linear-gradient(180deg,#fdfefe_0%,#e4e8ec_26%,#aab2ba_46%,#5b636b_53%,#b7bec5_70%,#f2f4f6_100%)] bg-clip-text text-transparent [filter:drop-shadow(0_1px_0_rgba(0,0,0,.9))]'
const silverPill =
  'inline-flex items-center gap-2 rounded-full border-2 border-white/80 bg-[linear-gradient(180deg,#fff,#dfe3e7_42%,#a9b0b8_56%,#e8ebee)] px-5 py-2.5 text-sm font-extrabold uppercase tracking-wide text-[#0e1114] shadow-[0_0_0_1px_#08090b,0_6px_16px_rgba(0,0,0,.5)] transition hover:shadow-[0_0_0_1px_#08090b,0_0_14px_rgba(61,155,255,.6)]'
const blackPill =
  'inline-flex items-center gap-2 rounded-full border-2 border-[#c9ced4] bg-[linear-gradient(180deg,#4a5057,#1a1d21_44%,#060708_54%,#1d2024)] px-5 py-2.5 text-sm font-extrabold uppercase tracking-wide text-[#f2f4f7] shadow-[0_0_0_1px_#050607,0_6px_16px_rgba(0,0,0,.5)] transition hover:border-[#8cc9ff] hover:shadow-[0_0_0_1px_#050607,0_0_14px_rgba(61,155,255,.6)]'

/** Dashboard card: the signed-in customer's own car and parts for it. Also remembers the car on this device for the sign-in screen. */
export function MyVehicleCard({ vehicle }: { vehicle: CustomerVehicle | null }) {
  useEffect(() => {
    try {
      if (vehicle) window.localStorage.setItem(REMEMBERED_VEHICLE_KEY, JSON.stringify(toRememberedVehicle(vehicle)))
      else window.localStorage.removeItem(REMEMBERED_VEHICLE_KEY)
    } catch {
      // Storage can be unavailable (private browsing); the dashboard still shows the car.
    }
  }, [vehicle])

  if (!vehicle) {
    return (
      <section aria-labelledby="my-vehicle-heading" className={`${plate} p-6 sm:p-8`}>
        <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#8cc9ff]">My vehicle</p>
        <h2 id="my-vehicle-heading" className={`mt-2 text-2xl font-black uppercase italic sm:text-3xl ${chrome}`}>Add your car</h2>
        <p className="mt-2 max-w-xl text-sm leading-6 text-slate-300">Request a quote with your car&apos;s make, model and year. Your account will then show your car here, with parts for it.</p>
        <div className="mt-5"><Link href="/quote" className={silverPill}><FileText className="size-4" aria-hidden="true" />Request a quote</Link></div>
      </section>
    )
  }

  const shortName = vehicle.model ?? vehicle.brandLabel
  return (
    <section aria-labelledby="my-vehicle-heading" className={`${plate} grid min-h-[230px] gap-4 p-6 sm:p-8 md:grid-cols-[1fr_1.1fr] md:items-center`}>
      <div className="relative z-10">
        <div className="flex items-center gap-3">
          {vehicle.logoUrl ? <span className="flex size-11 items-center justify-center rounded-full bg-[linear-gradient(180deg,#f4f6f8,#aeb5bc)] p-1.5 shadow-[0_0_0_2px_#2a2f35]"><img src={vehicle.logoUrl} alt="" className="max-h-full max-w-full object-contain" /></span> : <CarFront className="size-8 text-[#c9ced4]" aria-hidden="true" />}
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#8cc9ff]">My vehicle</p>
        </div>
        <h2 id="my-vehicle-heading" className={`mt-3 text-3xl font-black uppercase italic leading-tight sm:text-4xl ${chrome}`}>{vehicle.title}</h2>
        <p className="mt-2 text-sm leading-6 text-slate-300">Parts and quotes for your {vehicle.brandLabel}{vehicle.model ? ` ${vehicle.model}` : ''}.</p>
        <div className="mt-5 flex flex-wrap gap-3">
          <Link href={vehicle.shopUrl} className={silverPill}>Shop {shortName} parts<ArrowRight className="size-4" aria-hidden="true" /></Link>
          <Link href={vehicle.quoteUrl} className={blackPill}><FileText className="size-4" aria-hidden="true" />Get a quote</Link>
        </div>
        <p className="mt-4 text-xs text-slate-500">Based on your quote requests.</p>
      </div>
      {vehicle.carImage ? (
        <div className="relative -mx-2 md:mx-0">
          <div aria-hidden="true" className="absolute inset-x-6 bottom-2 h-6 rounded-[50%] bg-black/60 blur-md" />
          <img src={vehicle.carImage} alt={`${vehicle.brandLabel} car`} className="relative mx-auto max-h-56 w-full object-contain drop-shadow-[0_12px_18px_rgba(0,0,0,.6)]" />
        </div>
      ) : null}
    </section>
  )
}

/** Sign-in panel: the car remembered on this device, or nothing at all. */
export function RememberedVehiclePanel() {
  const [vehicle, setVehicle] = useState<RememberedVehicle | null>(null)
  useEffect(() => {
    try {
      setVehicle(parseRememberedVehicle(window.localStorage.getItem(REMEMBERED_VEHICLE_KEY)))
    } catch {
      setVehicle(null)
    }
  }, [])

  if (!vehicle) return null
  const forget = () => {
    try { window.localStorage.removeItem(REMEMBERED_VEHICLE_KEY) } catch { /* nothing stored */ }
    setVehicle(null)
  }
  return (
    <div className="relative mt-8 overflow-hidden rounded-2xl border border-white/15 bg-white/[0.05] p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          {vehicle.logoUrl ? <span className="flex size-9 items-center justify-center rounded-full bg-[linear-gradient(180deg,#f4f6f8,#aeb5bc)] p-1"><img src={vehicle.logoUrl} alt="" className="max-h-full max-w-full object-contain" /></span> : null}
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-orange-200">Your car</p>
            <p className={`text-lg font-black uppercase italic ${chrome}`}>{vehicle.title}</p>
          </div>
        </div>
        <button type="button" onClick={forget} aria-label="Forget this car on this device" title="Not your car? Forget it on this device" className="rounded-full p-1.5 text-neutral-400 transition hover:bg-white/10 hover:text-white"><X className="size-4" /></button>
      </div>
      {vehicle.carImage ? <img src={vehicle.carImage} alt="" className="mx-auto mt-2 max-h-40 w-full object-contain drop-shadow-[0_10px_14px_rgba(0,0,0,.6)]" /> : null}
      <p className="mt-2 text-xs text-neutral-400">Sign in to see parts and quotes for your car.</p>
    </div>
  )
}
