import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { SOURCE_COLUMNS } from '../src/schema.js';
import {
  INVENTORY_FIELDS, SYNC_NOTICE, deriveFromName, sourceValues, isProductImageUrl, inventoryAccess, inventoryMeta,
  refreshInventoryIndex, continueInventoryIndex, getInventoryMakes, getInventoryModels, listInventoryParts, getInventoryProduct,
  saveInventoryProduct, getInventoryQueue, publishInventoryChanges
} from '../src/inventory.js';

// Synthetic staff accounts and sample catalog rows only. Product titles follow the public catalog's
// "YEAR MAKE MODEL PART - variant" shape; no customer or personal data is used.
const ADMIN = { id: 'inv-admin', name: 'Fixture Admin', role: 'admin', is_active: 1 };
const MANAGER = { id: 'inv-manager', name: 'Fixture Manager', role: 'manager', is_active: 1 };
const BUYER = { id: 'inv-buyer', name: 'Fixture Buyer', role: 'staff', is_active: 1 };
const DEPT_BUYER = { id: 'inv-dept-buyer', name: 'Fixture Department Buyer', role: 'staff', is_active: 1 };
const STAFF = { id: 'inv-staff', name: 'Fixture Staff', role: 'staff', is_active: 1 };
const SALES = { id: 'inv-sales', name: 'Fixture Sales', role: 'sales', is_active: 1 };
const SCHEMAS = ['schema.sql', 'collaboration-schema.sql', 'oversight-schema.sql', 'inventory-schema.sql'];
const IMAGE = 'https://www.allusedautopartswarehouse.com/images/engines/1997-acura-cl-engine-complete.jpg';

function fixture(t) {
  const source = new DatabaseSync(':memory:'), ops = new DatabaseSync(':memory:');
  t.after(() => { source.close(); ops.close(); });
  for (const [table, columns] of Object.entries(SOURCE_COLUMNS)) source.exec(`CREATE TABLE "${table}" (${columns.map(c => '"' + c.key + '" ' + (c.sqlType || 'TEXT')).join(',')})`);
  for (const file of SCHEMAS) ops.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  const insert = (table, row) => { const k = Object.keys(row); source.prepare(`INSERT INTO "${table}" (${k.map(x => '"' + x + '"').join(',')}) VALUES(${k.map(() => '?').join(',')})`).run(...Object.values(row)); };
  insert('vehicle_makes', { id: 'mk-acura', name: 'Acura', slug: 'acura' });
  insert('vehicle_makes', { id: 'mk-honda', name: 'Honda', slug: 'honda' });
  insert('vehicle_models', { id: 'md-tl', make_id: 'mk-acura', name: 'TL', slug: 'tl' });
  insert('vehicle_models', { id: 'md-accord', make_id: 'mk-honda', name: 'Accord', slug: 'accord' });
  insert('categories', { id: 'cat-eng', name: 'Engine', slug: 'engine', is_active: 1, sort_order: 1 });
  insert('categories', { id: 'cat-trans', name: 'Transmission', slug: 'transmission', is_active: 1, sort_order: 2 });
  insert('suppliers', { id: 'sup-1', name: 'Sample Supplier' });
  const product = (id, extra) => insert('products', { id, status: 'published', currency: 'USD', created_at: '2026-12-01 10:00:00', updated_at: '2026-12-01 10:00:00', ...extra });
  product('p-cl-97', { name: '1997 Acura CL Engine - 2.2L (4 cylinder, VIN 1, 6th digit)', slug: 'engine-1997-acura-cl-2-2l', sku: 'SAMPLE-CL97', category_id: 'cat-eng', price_cents: 109812, stock_qty: 1, availability: 'in stock', condition: 'used', cost_cents: 50000 });
  product('p-cl-99', { name: '1999 Acura CL Transmission - AT', slug: 'transmission-1999-acura-cl', sku: 'SAMPLE-CL99', category_id: 'cat-trans', price_cents: 89900, stock_qty: 0 });
  product('p-tl-fit', { name: 'TL engine assembly (sample)', slug: 'tl-engine-sample', sku: 'SAMPLE-TL', category_id: 'cat-eng', price_cents: 150000, stock_qty: 3 });
  insert('product_fitments', { id: 'f-1', product_id: 'p-tl-fit', make_id: 'mk-acura', model_id: 'md-tl', year_from: 2004, year_to: 2008, engine: '3.2L V6' });
  product('p-accord', { name: '2016 Honda Accord Transmission - CVT', slug: 'transmission-2016-honda-accord', sku: 'SAMPLE-ACC', price_cents: 120000, stock_qty: 2 });
  insert('product_fitments', { id: 'f-2', product_id: 'p-accord', make_id: 'mk-honda', model_id: 'md-accord', year_from: 2013, year_to: 2017 });
  product('p-unknown', { name: 'Sample 2.5L engine', sku: 'SAMPLE-ENG', price_cents: 0 });
  insert('product_images', { id: 'img-1', product_id: 'p-cl-97', url: IMAGE, sort_order: 1, is_primary: 1 });
  insert('product_images', { id: 'img-2', product_id: 'p-cl-97', url: 'http://insecure.example/image.jpg', sort_order: 2, is_primary: 0 });
  insert('product_specs', { id: 's-1', product_id: 'p-cl-97', name: 'Engine size', value: '2.2L', sort_order: 1 });
  const bind = (db, name) => ({
    prepare(query) {
      const bound = values => ({
        bind: (...params) => { assert.ok(params.length <= 100, 'D1 allows at most 100 bound parameters'); return bound(params); },
        async first() { if (name === 'READ') assert.match(query, /^SELECT\b/); return db.prepare(query).get(...values) || null; },
        async all() { if (name === 'READ') assert.match(query, /^SELECT\b/); return { results: db.prepare(query).all(...values) }; },
        async run() { if (name === 'READ') throw new Error('Source writes are forbidden'); return { meta: { changes: db.prepare(query).run(...values).changes } }; },
        _exec() { if (name === 'READ') throw new Error('Source writes are forbidden'); return db.prepare(query).run(...values); }
      });
      return bound([]);
    },
    async batch(statements) { if (name === 'READ') throw new Error('Source writes are forbidden'); db.exec('BEGIN IMMEDIATE'); let results; try { results = statements.map(s => ({ success: true, meta: { changes: Number(s._exec().changes) } })); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; } return results; }
  });
  const env = { OPS: bind(ops, 'OPS'), READ: bind(source, 'READ') };
  const now = new Date().toISOString();
  ops.prepare("INSERT INTO ops_team_members(user_id,team,is_manager,updated_by,updated_at) VALUES(?,?,0,'fixture',?)").run(BUYER.id, 'buying', now);
  ops.prepare("INSERT INTO ops_department_members(user_id,department,updated_by,updated_at) VALUES(?,?,'fixture',?)").run(DEPT_BUYER.id, 'buying', now);
  return { env, ops, source, insert };
}
const live = user => async () => user;
const rid = () => crypto.randomUUID();
async function rejects(promise, status, code) { await assert.rejects(promise, error => { assert.equal(error.status, status, error.message); if (code) assert.equal(error.code, code); return true; }); }
async function buildIndex(f, user = ADMIN) { let result, restart = true; for (let i = 0; i < 20; i++) { result = await refreshInventoryIndex(f.env, user, { requestId: rid(), restart }, { verifySession: live(user) }); restart = false; if (result.done) break; } return result; }
const save = (f, user, changes, expectedRevision = 0, productId = 'p-cl-97', requestId = rid()) => saveInventoryProduct(f.env, user, { requestId, productId, expectedRevision, changes }, { verifySession: live(user) });

test('catalog titles derive make, model, year and part type the way the website groups them', () => {
  assert.deepEqual(deriveFromName('1997 Acura CL Engine - 2.2L (4 cylinder, VIN 1, 6th digit)'), { make: 'Acura', model: 'CL', year: 1997, partType: 'Engine' });
  assert.deepEqual(deriveFromName('2012 Chevy Silverado 1500 Transmission - AT'), { make: 'Chevrolet', model: 'Silverado 1500', year: 2012, partType: 'Transmission' });
  assert.deepEqual(deriveFromName('2005 Mercedes-Benz C230 Engine - 1.8L'), { make: 'Mercedes-Benz', model: 'C230', year: 2005, partType: 'Engine' });
  assert.equal(deriveFromName('Sample 2.5L engine').make, '');
  assert.equal(deriveFromName('').make, undefined);
  assert.equal(isProductImageUrl(IMAGE), true);
  for (const bad of ['http://example.com/a.jpg', 'javascript:alert(1)', 'https://user:pw@example.com/a.jpg', 'https://127.0.0.1/a.jpg', '/images/../secret.jpg', 'https://localhost/a.jpg']) assert.equal(isProductImageUrl(bad), false, bad);
});

test('source values follow fitment first, then the title, and drop unsafe images', () => {
  const values = sourceValues({ product: { id: 'x', name: '1997 Acura CL Engine - 2.2L', price_cents: 100, stock_qty: 0, availability: 'in stock' }, images: [{ url: IMAGE }, { url: 'http://insecure.example/a.jpg' }], makes: ['Acura'] });
  assert.equal(values.make, 'Acura'); assert.equal(values.model, 'CL'); assert.equal(values.year_from, 1997); assert.equal(values.year_to, 1997);
  assert.equal(values.availability, 'out_of_stock'); assert.deepEqual(values.images, [IMAGE]); assert.equal(values.warranty, '90 Days'); assert.equal(values.slug, '1997-acura-cl-engine-2-2l');
  const fitted = sourceValues({ product: { id: 'y', name: 'Anything' }, fitments: [{ make_name: 'Honda', model_name: 'Accord', year_from: 2013, year_to: 2017 }] });
  assert.equal(fitted.make, 'Honda'); assert.equal(fitted.model, 'Accord'); assert.equal(fitted.year_from, 2013); assert.equal(fitted.year_to, 2017);
});

test('the index groups staging products by make and model, with filters and search', async t => {
  const f = fixture(t);
  const empty = await getInventoryMakes(f.env, MANAGER);
  assert.equal(empty.index.status, 'empty'); assert.equal(empty.makes.length, 0);
  const built = await buildIndex(f);
  assert.equal(built.done, true); assert.equal(built.index.status, 'ready'); assert.equal(built.index.indexed, 5);
  const makes = await getInventoryMakes(f.env, STAFF);
  assert.deepEqual(makes.makes.map(m => [m.make, m.parts, m.models]), [['Acura', 3, 2], ['Honda', 1, 1], ['Unassigned', 1, 1]]);
  assert.equal(makes.websiteSync.enabled, false);
  const models = await getInventoryModels(f.env, STAFF, new URLSearchParams({ make: 'acura' }));
  assert.deepEqual(models.models.map(m => [m.model, m.parts, m.yearFrom, m.yearTo]), [['CL', 2, 1997, 1999], ['TL', 1, 2004, 2008]]);
  const cl = await listInventoryParts(f.env, STAFF, new URLSearchParams({ make: 'acura', model: 'cl' }));
  assert.equal(cl.total, 2); assert.deepEqual(cl.partTypes.map(p => p.name), ['Engine', 'Transmission']);
  assert.equal(cl.rows[0].id, 'p-cl-99'); assert.equal(cl.rows[1].imageUrl, IMAGE);
  assert.deepEqual((await listInventoryParts(f.env, STAFF, new URLSearchParams({ make: 'acura', model: 'cl', partType: 'engine' }))).rows.map(r => r.id), ['p-cl-97']);
  assert.deepEqual((await listInventoryParts(f.env, STAFF, new URLSearchParams({ make: 'acura', year: '2006' }))).rows.map(r => r.id), ['p-tl-fit']);
  assert.deepEqual((await listInventoryParts(f.env, STAFF, new URLSearchParams({ make: 'acura', stock: 'out_of_stock' }))).rows.map(r => r.id), ['p-cl-99']);
  assert.deepEqual((await listInventoryParts(f.env, STAFF, new URLSearchParams({ make: 'acura', priceMin: '1000', priceMax: '1200' }))).rows.map(r => r.id), ['p-cl-97']);
  assert.deepEqual((await listInventoryParts(f.env, STAFF, new URLSearchParams({ search: 'sample-acc' }))).rows.map(r => r.id), ['p-accord']);
  await rejects(listInventoryParts(f.env, STAFF, new URLSearchParams({ make: 'acura', stock: 'everything' })), 400);
  await rejects(listInventoryParts(f.env, STAFF, new URLSearchParams({ make: "acura' OR 1=1" })), 400);
  await rejects(listInventoryParts(f.env, STAFF, new URLSearchParams()), 400);
  f.source.prepare("DELETE FROM products WHERE id='p-unknown'").run();
  await buildIndex(f);
  assert.deepEqual((await getInventoryMakes(f.env, STAFF)).makes.map(m => m.make), ['Acura', 'Honda']);
});

test('the background fill indexes the whole catalog without a browser, and parallel steps never double count', async t => {
  const f = fixture(t);
  for (let i = 0; i < 400; i++) f.insert('products', { id: 'p-z-' + String(i).padStart(3, '0'), name: `2010 Honda Accord Engine - sample ${i}`, status: 'published', price_cents: 1000 + i });
  const first = await continueInventoryIndex(f.env);
  assert.equal(first.advanced, true); assert.equal(first.done, false); assert.equal(first.index.status, 'running'); assert.equal(first.index.indexed, 200);
  const pair = await Promise.all([continueInventoryIndex(f.env), continueInventoryIndex(f.env)]);
  assert.equal(pair.filter(r => r.advanced).length, 1, 'only one of two parallel steps lands');
  const last = await continueInventoryIndex(f.env);
  assert.equal(last.done, true); assert.equal(last.index.status, 'ready');
  assert.equal(last.index.indexed, 405); assert.equal(f.ops.prepare('SELECT COUNT(*) AS n FROM ops_catalog_index').get().n, 405);
  assert.equal(f.ops.prepare("SELECT COUNT(*) AS n FROM events WHERE action='inventory_index_refreshed'").get().n, 1);
  const idle = await continueInventoryIndex(f.env);
  assert.equal(idle.advanced, false); assert.equal(idle.done, true); assert.equal(idle.index.indexed, 405);
  const again = await continueInventoryIndex(f.env, { restart: true });
  assert.equal(again.advanced, true); assert.equal(again.index.indexed, 200);
});

test('only administrators and the buying team can edit; everyone else with inventory access reads', async t => {
  const f = fixture(t);
  assert.deepEqual(await inventoryAccess(f.env, ADMIN), { canRead: true, canEdit: true, canRefreshIndex: true, via: 'admin' });
  assert.equal((await inventoryAccess(f.env, BUYER)).canEdit, true);
  assert.equal((await inventoryAccess(f.env, DEPT_BUYER)).canEdit, true);
  assert.equal((await inventoryAccess(f.env, MANAGER)).canEdit, false); assert.equal((await inventoryAccess(f.env, MANAGER)).canRefreshIndex, true);
  assert.equal((await inventoryAccess(f.env, STAFF)).canEdit, false); assert.equal((await inventoryAccess(f.env, STAFF)).canRefreshIndex, false);
  assert.deepEqual(await inventoryMeta(f.env, SALES), { canRead: false, canEdit: false });
  await rejects(getInventoryMakes(f.env, SALES), 403, 'INVENTORY_FORBIDDEN');
  await rejects(getInventoryProduct(f.env, SALES, 'p-cl-97'), 403, 'INVENTORY_FORBIDDEN');
  const view = await getInventoryProduct(f.env, STAFF, 'p-cl-97');
  assert.equal(view.canEdit, false); assert.equal(view.values.cost_cents, undefined); assert.equal(view.fields.some(field => field.key === 'cost_cents'), false);
  assert.equal((await getInventoryProduct(f.env, MANAGER, 'p-cl-97')).values.cost_cents, 50000);
  for (const user of [STAFF, MANAGER]) await rejects(save(f, user, { price_cents: 99900 }), 403, 'INVENTORY_FORBIDDEN');
  await rejects(refreshInventoryIndex(f.env, STAFF, { requestId: rid() }, { verifySession: live(STAFF) }), 403, 'INVENTORY_FORBIDDEN');
  await rejects(save(f, BUYER, { cost_cents: 100 }), 403, 'INVENTORY_FORBIDDEN');
  await rejects(save(f, BUYER, { price_cents: 99900 }, 0, 'p-cl-97', rid()).then(() => saveInventoryProduct(f.env, BUYER, { requestId: rid(), productId: 'p-cl-97', expectedRevision: 1, changes: { name: 'Changed title' } }, { verifySession: live({ ...BUYER, role: 'manager' }) })), 403, 'INVENTORY_SESSION_CHANGED');
  await rejects(saveInventoryProduct(f.env, BUYER, { requestId: rid(), productId: 'p-cl-97', expectedRevision: 1, changes: { name: 'X title' } }), 401, 'INVENTORY_SESSION_CHANGED');
  assert.equal(f.ops.prepare('SELECT revision FROM ops_catalog_product_edits').get().revision, 1);
});

test('a save keeps the source untouched and records history, one audit event per field and a pending change set', async t => {
  const f = fixture(t);
  await buildIndex(f);
  const before = await getInventoryProduct(f.env, ADMIN, 'p-cl-97');
  assert.equal(before.revision, 0); assert.equal(before.values.make, 'Acura'); assert.equal(before.values.part_type, 'Engine');
  assert.deepEqual(before.values.specs, [{ name: 'Engine size', value: '2.2L' }]); assert.deepEqual(before.values.images, [IMAGE]);
  assert.equal(before.website.path, '/brands/acura/engine-1997-acura-cl-2-2l');
  for (const field of INVENTORY_FIELDS) assert.ok(Object.hasOwn(before.values, field.key), field.key + ' is present on the product page');
  const result = await save(f, ADMIN, { price_cents: 99900, name: '1997 Acura CL Engine - 2.2L tested', specs: [{ name: 'Engine size', value: '2.2L' }, { name: 'Compression', value: 'Tested' }], tier_saver_cents: 90000, tier_standard_cents: 99900, tier_premium_cents: 110000 });
  assert.deepEqual(result.changed.sort(), ['name', 'price_cents', 'specs', 'tier_premium_cents', 'tier_saver_cents', 'tier_standard_cents']);
  assert.equal(result.view.revision, 1); assert.equal(result.view.values.price_cents, 99900); assert.equal(result.view.source.price_cents, 109812);
  assert.equal(result.view.pending.count, 1); assert.equal(result.view.history.length, 6); assert.equal(result.view.websiteSync.enabled, false);
  assert.equal(f.source.prepare("SELECT price_cents FROM products WHERE id='p-cl-97'").get().price_cents, 109812);
  const price = f.ops.prepare("SELECT * FROM ops_catalog_field_history WHERE field='price_cents'").get();
  assert.equal(JSON.parse(price.old_json), 109812); assert.equal(JSON.parse(price.new_json), 99900); assert.equal(price.actor_id, ADMIN.id); assert.ok(price.created_at);
  const events = f.ops.prepare("SELECT * FROM events WHERE action='inventory_field_changed' ORDER BY detail").all();
  assert.equal(events.length, 6); assert.ok(events.every(e => e.actor_id === ADMIN.id && e.module === 'parts' && e.record_id === 'p-cl-97' && e.created_at));
  assert.ok(events.some(e => e.detail.startsWith('Price: $1,098.12 → $999.00.')));
  const queue = f.ops.prepare('SELECT * FROM ops_catalog_publish_queue').all();
  assert.equal(queue.length, 1); assert.equal(queue[0].status, 'pending_publish'); assert.equal(JSON.parse(queue[0].changes_json).length, 6);
  const indexed = f.ops.prepare("SELECT price_cents,edited,name FROM ops_catalog_index WHERE product_id='p-cl-97'").get();
  assert.equal(indexed.price_cents, 99900); assert.equal(indexed.edited, 1); assert.equal(indexed.name, '1997 Acura CL Engine - 2.2L tested');
  // Moving a product to another make/model moves it in the browser.
  await save(f, BUYER, { make: 'Honda', model: 'Accord', year_from: 2013, year_to: 2014 }, 1);
  assert.deepEqual((await getInventoryModels(f.env, STAFF, new URLSearchParams({ make: 'honda' }))).models.map(m => [m.model, m.parts]), [['Accord', 2]]);
  // Reverting a value to the staging value removes it from the overlay.
  const reverted = await save(f, ADMIN, { price_cents: 109812, make: 'Acura', model: 'CL', year_from: 1997, year_to: 1997 }, 2);
  assert.equal(reverted.view.edited.includes('price_cents'), false); assert.equal(reverted.view.values.price_cents, 109812);
  assert.equal(reverted.view.history.filter(row => row.field === 'price_cents').length, 2);
});

test('edits are validated field by field and across related fields', async t => {
  const f = fixture(t);
  const bad = async (changes, pattern) => { await assert.rejects(save(f, ADMIN, changes), error => { assert.equal(error.status, 400); assert.match(error.message, pattern); return true; }); };
  await bad({ unknown_column: 'x' }, /not an editable product field/);
  await bad({ id: 'p-other' }, /not an editable product field/);
  await bad({ created_at: '2020-01-01' }, /not an editable product field/);
  await bad({ name: 'x' }, /Title: enter at least 2/);
  await bad({ name: 'a'.repeat(201) }, /Title: use at most 200/);
  await bad({ name: 'Line one\nline two' }, /Title: remove unsupported/);
  await bad({ price_cents: 10.5 }, /Price: enter an amount/);
  await bad({ price_cents: -1 }, /Price: enter an amount/);
  await bad({ price_cents: '999' }, /Price: enter an amount/);
  await bad({ stock_qty: 1.5 }, /Stock quantity: enter a whole number/);
  await bad({ condition: 'like new' }, /Condition: choose a listed option/);
  await bad({ images: ['http://insecure.example/a.jpg'] }, /Image gallery: use public https/);
  await bad({ images: ['javascript:alert(1)'] }, /Image gallery: use public https/);
  await bad({ images: [IMAGE, IMAGE] }, /remove duplicate/);
  await bad({ images: Array.from({ length: 9 }, (_, i) => `https://img.example.com/${i}.jpg`) }, /up to 8/);
  await bad({ specs: [{ name: 'A', value: '1' }, { name: 'a', value: '2' }] }, /must be unique/);
  await bad({ specs: [{ name: 'A', value: '' }] }, /names up to 80/);
  await bad({ specs: [{ name: 'A', value: '1', extra: 1 }] }, /each row needs/);
  await bad({ slug: 'Not A Slug' }, /URL slug: use lowercase/);
  await bad({ sale_starts_at: '2026-02-30' }, /Sale starts: enter a valid date/);
  await bad({ is_featured: 'yes' }, /Featured product: choose yes or no/);
  await bad({ category_id: 'cat-missing' }, /Category: choose a listed option/);
  await bad({ year_from: 2010, year_to: 2005 }, /first year must not be after/);
  await bad({ stock_qty: 0, availability: 'in_stock' }, /zero quantity cannot be marked in stock/);
  await bad({ compare_at_cents: 100000 }, /compare-at price must be higher/);
  await bad({ sales_mode: 'buy_now', price_cents: 0 }, /Buy now needs a price/);
  await bad({ tier_saver_cents: 120000, tier_standard_cents: 100000 }, /mileage tiers/);
  await bad({ sale_starts_at: '2026-12-10', sale_ends_at: '2026-12-01' }, /end on or after/);
  await bad({ make: '' }, /Make: enter at least 1/);
  await rejects(saveInventoryProduct(f.env, ADMIN, { requestId: rid(), productId: 'p-cl-97', expectedRevision: 0, changes: {} }, { verifySession: live(ADMIN) }), 400);
  await rejects(saveInventoryProduct(f.env, ADMIN, { requestId: 'not-a-uuid', productId: 'p-cl-97', expectedRevision: 0, changes: { name: 'Valid title' } }, { verifySession: live(ADMIN) }), 400);
  await rejects(saveInventoryProduct(f.env, ADMIN, { requestId: rid(), productId: 'p-cl-97', expectedRevision: 0, changes: { name: 'Valid title' }, actorId: 'someone-else' }, { verifySession: live(ADMIN) }), 400);
  await rejects(save(f, ADMIN, { name: 'Valid title' }, 0, 'p-missing'), 404, 'INVENTORY_NOT_FOUND');
  assert.equal(f.ops.prepare('SELECT COUNT(*) AS n FROM ops_catalog_product_edits').get().n, 0);
  assert.equal(f.ops.prepare('SELECT COUNT(*) AS n FROM events').get().n, 0);
  const ok = await save(f, ADMIN, { category_id: 'cat-trans', supplier_id: 'sup-1', sale_starts_at: '2026-12-01', sale_ends_at: '2026-12-31', compare_at_cents: 150000, is_featured: true, description: 'Line one\nLine two', images: [IMAGE, '/images/engines/sample.jpg'] });
  assert.equal(ok.changed.length, 8);
});

test('stale revisions conflict, retries replay safely and unchanged values save nothing', async t => {
  const f = fixture(t);
  const requestId = rid();
  const first = await save(f, ADMIN, { price_cents: 99900 }, 0, 'p-cl-97', requestId);
  assert.equal(first.view.revision, 1);
  const replay = await save(f, ADMIN, { price_cents: 99900 }, 0, 'p-cl-97', requestId);
  assert.equal(replay.replayed, true);
  assert.equal(f.ops.prepare('SELECT COUNT(*) AS n FROM ops_catalog_field_history').get().n, 1);
  assert.equal(f.ops.prepare('SELECT COUNT(*) AS n FROM ops_catalog_publish_queue').get().n, 1);
  await rejects(save(f, BUYER, { price_cents: 88800 }, 0), 409, 'INVENTORY_CONFLICT');
  const unchanged = await save(f, ADMIN, { price_cents: 99900 }, 1);
  assert.equal(unchanged.unchanged, true);
  assert.equal(f.ops.prepare('SELECT COUNT(*) AS n FROM events').get().n, 1);
});

test('website sync defaults off and blocks every publish; the queue keeps pending changes', async t => {
  const f = fixture(t);
  assert.equal(f.ops.prepare("SELECT value FROM settings WHERE key='website_sync_enabled'").get().value, 'false');
  assert.deepEqual((await inventoryMeta(f.env, ADMIN)).websiteSync, { enabled: false, notice: SYNC_NOTICE });
  assert.match(SYNC_NOTICE, /^Website sync is off until the owner approves it\./);
  await save(f, BUYER, { stock_qty: 4 });
  const queue = await getInventoryQueue(f.env, STAFF);
  assert.equal(queue.canPublish, false); assert.equal(queue.counts.pending_publish, 1); assert.equal(queue.items[0].changes[0].label, 'Stock quantity');
  assert.equal(queue.items[0].changes[0].old, '1'); assert.equal(queue.items[0].changes[0].new, '4');
  await rejects(publishInventoryChanges(f.env, ADMIN, { requestId: rid() }, { verifySession: live(ADMIN) }), 409, 'INVENTORY_SYNC_DISABLED');
  await rejects(publishInventoryChanges(f.env, STAFF, { requestId: rid() }, { verifySession: live(STAFF) }), 403, 'INVENTORY_FORBIDDEN');
  for (const value of ['TRUE', '1', 'yes', ' true']) {
    f.ops.prepare("UPDATE settings SET value=? WHERE key='website_sync_enabled'").run(value);
    assert.equal((await inventoryMeta(f.env, ADMIN)).websiteSync.enabled, false, value);
    await rejects(publishInventoryChanges(f.env, ADMIN, { requestId: rid() }, { verifySession: live(ADMIN) }), 409, 'INVENTORY_SYNC_DISABLED');
  }
  // Even an approved flag cannot publish: no website target is bound in this build.
  f.ops.prepare("UPDATE settings SET value='true' WHERE key='website_sync_enabled'").run();
  await rejects(publishInventoryChanges(f.env, ADMIN, { requestId: rid() }, { verifySession: live(ADMIN) }), 503, 'INVENTORY_SYNC_NOT_CONFIGURED');
  assert.equal(f.ops.prepare("SELECT COUNT(*) AS n FROM ops_catalog_publish_queue WHERE status='pending_publish'").get().n, 1);
  assert.equal(f.ops.prepare("SELECT COUNT(*) AS n FROM events WHERE action='inventory_publish_blocked'").get().n, 6);
  f.ops.exec("DELETE FROM settings WHERE key='website_sync_enabled'");
  assert.equal((await inventoryMeta(f.env, ADMIN)).websiteSync.enabled, false);
});

test('missing inventory storage fails closed with a clear message', async t => {
  const f = fixture(t);
  f.ops.exec('DROP TABLE ops_catalog_product_edits');
  await rejects(save(f, ADMIN, { price_cents: 99900 }), 503, 'INVENTORY_STORAGE_UNAVAILABLE');
  await rejects(getInventoryProduct(f.env, ADMIN, 'p-cl-97'), 503, 'INVENTORY_STORAGE_UNAVAILABLE');
});
