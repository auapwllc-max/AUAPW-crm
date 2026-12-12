// The customer's own car, worked out from the make, model and year on their own
// quote requests. Nothing new is stored on the server: the dashboard route reads
// the signed-in customer's quotes and passes them here.

export interface VehicleQuote {
  make: string | null
  model: string | null
  year: string | null
  createdAt: string | null
}

export interface CustomerVehicle {
  brandSlug: string
  brandLabel: string
  model: string | null
  year: string | null
  title: string
  carImage: string | null
  logoUrl: string | null
  shopUrl: string
  quoteUrl: string
  quoteCount: number
}

// Common ways customers type a make, mapped to the site's brand slugs.
const MAKE_ALIASES: Record<string, string> = {
  chevy: 'chevrolet',
  vw: 'volkswagen',
  volkswagon: 'volkswagen',
  mercedes: 'mercedes-benz',
  benz: 'mercedes-benz',
  'mercedes benz': 'mercedes-benz',
  landrover: 'land-rover',
  'range rover': 'land-rover',
  alfa: 'alfa-romeo',
  infinity: 'infiniti',
}

// No /brand-cars/<brand>-car.png exists for these makes (same list as the brand pages).
const BRANDS_WITHOUT_CAR_IMAGE = new Set(['aston-martin', 'austin'])

const clean = (value: string | null | undefined, max = 60) =>
  typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max) : ''

export function makeToBrandSlug(make: string | null | undefined): string {
  const text = clean(make).toLowerCase()
  if (!text) return ''
  const alias = MAKE_ALIASES[text] ?? MAKE_ALIASES[text.replace(/-/g, ' ')]
  if (alias) return alias
  return text.replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

const validYear = (year: string | null) => {
  const text = clean(year, 4)
  const value = Number(text)
  return /^\d{4}$/.test(text) && value >= 1950 && value <= new Date().getUTCFullYear() + 1 ? text : null
}

/**
 * Picks the customer's car: the make/model/year they ask about most often,
 * the most recent one on a tie. Only makes the site sells (knownBrands) count.
 */
export function pickCustomerVehicle(
  quotes: VehicleQuote[],
  knownBrands: { slug: string; label: string }[],
  logoFor: (label: string) => string = () => '',
): CustomerVehicle | null {
  const labels = new Map(knownBrands.map((brand) => [brand.slug, brand.label]))
  const groups = new Map<string, { brandSlug: string; model: string | null; year: string | null; count: number; latest: number }>()
  for (const quote of quotes.slice(0, 100)) {
    const brandSlug = makeToBrandSlug(quote.make)
    if (!labels.has(brandSlug)) continue
    const model = clean(quote.model) || null
    const year = validYear(quote.year)
    const key = `${brandSlug}|${(model ?? '').toLowerCase()}|${year ?? ''}`
    const time = Date.parse(quote.createdAt ?? '') || 0
    const group = groups.get(key) ?? { brandSlug, model, year, count: 0, latest: 0 }
    group.count += 1
    group.latest = Math.max(group.latest, time)
    groups.set(key, group)
  }
  const best = [...groups.values()].sort((a, b) => b.count - a.count || b.latest - a.latest || Number(!!b.model) - Number(!!a.model))[0]
  if (!best) return null
  const brandLabel = labels.get(best.brandSlug) as string
  const title = [best.year, brandLabel, best.model].filter(Boolean).join(' ')
  const shop = new URLSearchParams()
  if (best.model) shop.set('model', best.model)
  const logo = logoFor(brandLabel)
  return {
    brandSlug: best.brandSlug,
    brandLabel,
    model: best.model,
    year: best.year,
    title,
    carImage: BRANDS_WITHOUT_CAR_IMAGE.has(best.brandSlug) ? null : `/brand-cars/${best.brandSlug}-car.png`,
    logoUrl: logo.startsWith('/') && !logo.startsWith('//') ? logo : null,
    shopUrl: `/brands/${best.brandSlug}${shop.size ? `?${shop}` : ''}`,
    quoteUrl: `/quote?${new URLSearchParams({ make: brandLabel })}`,
    quoteCount: best.count,
  }
}

// What the sign-in screen remembers on this device: the car only, never who the customer is.
export const REMEMBERED_VEHICLE_KEY = 'auapw-my-vehicle'

export interface RememberedVehicle {
  brandSlug: string
  title: string
  carImage: string | null
  logoUrl: string | null
  shopUrl: string
}

export function toRememberedVehicle(vehicle: CustomerVehicle): RememberedVehicle {
  return { brandSlug: vehicle.brandSlug, title: vehicle.title, carImage: vehicle.carImage, logoUrl: vehicle.logoUrl, shopUrl: vehicle.shopUrl }
}

/** Reads a remembered car back, accepting only the same-site paths this file produces. */
export function parseRememberedVehicle(raw: string | null): RememberedVehicle | null {
  if (!raw || raw.length > 2000) return null
  try {
    const value = JSON.parse(raw) as Record<string, unknown>
    const slug = typeof value.brandSlug === 'string' && /^[a-z0-9-]{2,40}$/.test(value.brandSlug) ? value.brandSlug : ''
    const title = clean(typeof value.title === 'string' ? value.title : '', 120)
    if (!slug || !title) return null
    const local = (path: unknown, prefix: string) =>
      typeof path === 'string' && path.startsWith(prefix) && !path.includes('..') && !path.includes('//') && !/[\\\s"'<>]/.test(path) ? path : null
    return {
      brandSlug: slug,
      title,
      carImage: local(value.carImage, `/brand-cars/${slug}-car.`),
      logoUrl: local(value.logoUrl, '/logos/'),
      shopUrl: local(value.shopUrl, `/brands/${slug}`) ?? `/brands/${slug}`,
    }
  } catch {
    return null
  }
}
