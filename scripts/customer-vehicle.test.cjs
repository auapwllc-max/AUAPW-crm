const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const ts = require('typescript')
const output = ts.transpileModule(readFileSync('lib/customer-vehicle.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const mod = { exports: {} }
new Function('require', 'module', 'exports', output)(require, mod, mod.exports)
const { pickCustomerVehicle, makeToBrandSlug, toRememberedVehicle, parseRememberedVehicle } = mod.exports
const BRANDS = [{ slug: 'honda', label: 'Honda' }, { slug: 'chevrolet', label: 'Chevrolet' }, { slug: 'mercedes-benz', label: 'Mercedes-Benz' }, { slug: 'aston-martin', label: 'Aston Martin' }, { slug: 'land-rover', label: 'Land Rover' }]
const logo = label => `/logos/${label.toLowerCase()}.png`
const q = (make, model, year, createdAt) => ({ make, model, year, createdAt })

test('the customer car is the make/model/year they ask about most, newest on a tie', () => {
  const vehicle = pickCustomerVehicle([
    q('Chevy', 'Silverado', '2014', '2026-12-01T00:00:00Z'),
    q('honda', 'Accord', '2018', '2026-11-01T00:00:00Z'),
    q('Honda', 'accord', '2018', '2026-11-20T00:00:00Z'),
  ], BRANDS, logo)
  assert.equal(vehicle.title, '2018 Honda Accord')
  assert.equal(vehicle.brandSlug, 'honda')
  assert.equal(vehicle.carImage, '/brand-cars/honda-car.png')
  assert.equal(vehicle.logoUrl, '/logos/honda.png')
  assert.equal(vehicle.shopUrl, '/brands/honda?model=Accord')
  assert.equal(vehicle.quoteUrl, '/quote?make=Honda')
  assert.equal(vehicle.quoteCount, 2)
  const tie = pickCustomerVehicle([q('Honda', 'Civic', '2010', '2026-01-01T00:00:00Z'), q('Chevrolet', 'Malibu', '2012', '2026-06-01T00:00:00Z')], BRANDS)
  assert.equal(tie.title, '2012 Chevrolet Malibu')
})

test('makes are normalised and only brands the site sells count', () => {
  assert.equal(makeToBrandSlug('Mercedes'), 'mercedes-benz')
  assert.equal(makeToBrandSlug(' Land Rover '), 'land-rover')
  assert.equal(makeToBrandSlug('Range Rover'), 'land-rover')
  assert.equal(pickCustomerVehicle([q('Unknownmake', 'X', '2020', null), q(null, null, null, null)], BRANDS), null)
  assert.equal(pickCustomerVehicle([], BRANDS), null)
  const odd = pickCustomerVehicle([q('Honda', '<b>Fit</b>', '3020', null)], BRANDS)
  assert.equal(odd.year, null, 'impossible years are dropped')
  assert.doesNotMatch(odd.title, /[<>]/)
  assert.equal(pickCustomerVehicle([q('Aston Martin', 'DB9', '2008', null)], BRANDS).carImage, null, 'makes without a car picture show none')
  assert.equal(pickCustomerVehicle([q('Honda', 'Fit', '2012', null)], BRANDS, () => 'https://evil.example/x.png').logoUrl, null)
})

test('the sign-in screen remembers only the car, and rejects tampered values', () => {
  const vehicle = pickCustomerVehicle([q('Honda', 'Accord', '2018', null)], BRANDS, logo)
  const stored = JSON.stringify(toRememberedVehicle(vehicle))
  assert.doesNotMatch(stored, /@|email|name"/i, 'no customer identity is stored')
  assert.deepEqual(parseRememberedVehicle(stored), toRememberedVehicle(vehicle))
  const bad = parseRememberedVehicle(JSON.stringify({ brandSlug: 'honda', title: 'x', carImage: 'javascript:alert(1)', logoUrl: '//evil.example/a.png', shopUrl: 'https://evil.example' }))
  assert.equal(bad.carImage, null); assert.equal(bad.logoUrl, null); assert.equal(bad.shopUrl, '/brands/honda')
  assert.equal(parseRememberedVehicle(JSON.stringify({ brandSlug: '../x', title: 'x' })), null)
  assert.equal(parseRememberedVehicle('not json'), null)
  assert.equal(parseRememberedVehicle(null), null)
})
