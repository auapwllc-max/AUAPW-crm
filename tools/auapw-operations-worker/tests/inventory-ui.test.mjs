import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import vm from 'node:vm';
import { SOURCE_COLUMNS } from '../src/schema.js';
import { INVENTORY_FIELDS, INVENTORY_TABS, refreshInventoryIndex, getInventoryMakes, getInventoryProduct, getInventoryQueue } from '../src/inventory.js';

const source = readFileSync(new URL('../src/inventory-ui.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/inventory-ui.css', import.meta.url), 'utf8');
const template = readFileSync(new URL('../src/ui.html', import.meta.url), 'utf8');
const build = readFileSync(new URL('../scripts/build.mjs', import.meta.url), 'utf8');
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const XSS = '<img src=x onerror=alert(1)><script>alert(1)</script>';
const ADMIN = { id: 'inv-ui-admin', name: 'Fixture Admin', role: 'admin', is_active: 1 };
const STAFF = { id: 'inv-ui-staff', name: 'Fixture Staff', role: 'staff', is_active: 1 };

// Real server responses from a synthetic in-memory catalog, so the UI is exercised against the actual API shape.
async function serverData() {
  const src = new DatabaseSync(':memory:'), ops = new DatabaseSync(':memory:');
  for (const [table, columns] of Object.entries(SOURCE_COLUMNS)) src.exec(`CREATE TABLE "${table}" (${columns.map(c => '"' + c.key + '" ' + (c.sqlType || 'TEXT')).join(',')})`);
  for (const file of ['schema.sql', 'collaboration-schema.sql', 'oversight-schema.sql', 'inventory-schema.sql']) ops.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  const insert = (table, row) => { const k = Object.keys(row); src.prepare(`INSERT INTO "${table}" (${k.map(x => '"' + x + '"').join(',')}) VALUES(${k.map(() => '?').join(',')})`).run(...Object.values(row)); };
  insert('products', { id: 'p-cl-97', status: 'published', currency: 'USD', name: '1997 Acura CL Engine - 2.2L', slug: 'engine-1997-acura-cl-2-2l', sku: 'SAMPLE-CL97', price_cents: 109812, stock_qty: 1, condition: 'used', created_at: '2026-12-01 10:00:00', updated_at: '2026-12-01 10:00:00' });
  insert('products', { id: 'p-xss', status: 'published', currency: 'USD', name: '1999 Acura TL Engine ' + XSS, slug: 'engine-1999-acura-tl', sku: 'SAMPLE-XSS', price_cents: 50000, stock_qty: 0, description: XSS, created_at: '2026-12-01 10:00:00', updated_at: '2026-12-01 10:00:00' });
  insert('product_images', { id: 'img-1', product_id: 'p-cl-97', url: 'https://www.allusedautopartswarehouse.com/images/engines/1997-acura-cl-engine-complete.jpg', sort_order: 1, is_primary: 1 });
  insert('product_specs', { id: 's-1', product_id: 'p-cl-97', name: 'Engine size', value: '2.2L', sort_order: 1 });
  const bind = (db, name) => ({
    prepare(query) {
      const bound = values => ({
        bind: (...params) => bound(params),
        async first() { return db.prepare(query).get(...values) || null; },
        async all() { return { results: db.prepare(query).all(...values) }; },
        async run() { if (name === 'READ') throw new Error('Source writes are forbidden'); return { meta: { changes: db.prepare(query).run(...values).changes } }; },
        _exec() { if (name === 'READ') throw new Error('Source writes are forbidden'); return db.prepare(query).run(...values); }
      });
      return bound([]);
    },
    async batch(statements) { db.exec('BEGIN IMMEDIATE'); try { for (const s of statements) s._exec(); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; } return statements.map(() => ({ success: true })); }
  });
  const env = { OPS: bind(ops, 'OPS'), READ: bind(src, 'READ') }, live = user => async () => ({ ...user });
  for (let i = 0, restart = true; i < 10; i++, restart = false) if ((await refreshInventoryIndex(env, ADMIN, { requestId: crypto.randomUUID(), restart }, { verifySession: live(ADMIN) })).done) break;
  return {
    makes: await getInventoryMakes(env, ADMIN), product: await getInventoryProduct(env, ADMIN, 'p-cl-97'), xss: await getInventoryProduct(env, ADMIN, 'p-xss'),
    staffProduct: await getInventoryProduct(env, STAFF, 'p-cl-97'), queue: await getInventoryQueue(env, ADMIN), close() { src.close(); ops.close(); }
  };
}

function sandbox({ responses, inventory = { canRead: true, canEdit: true, canRefreshIndex: true } }) {
  const page = { innerHTML: '' }, requests = [], toasts = [], routes = [], listeners = {}, timers = [], focused = [];
  const context = {
    S: { user: { id: 'inv-ui-admin', role: 'admin', name: 'Fixture Admin' }, meta: { inventory }, request: 1 },
    $: selector => selector === '#page' ? page : null, $$: () => [], esc: escape, human: v => String(v).replace(/_/g, ' '),
    icon: n => `<i data-icon="${n}"></i>`, num: v => String(Number(v || 0)), datetime: v => String(v || ''),
    empty: (title, desc, _kind, action = '') => `<div class="empty"><h3>${escape(title)}</h3><p>${escape(desc)}</p>${action}</div>`,
    pageHeader: (title, desc, actions = '', eyebrow = '') => `<header class="page-header"><div>${escape(eyebrow)}</div><h1>${escape(title)}</h1><p>${escape(desc)}</p>${actions}</header>`,
    toast: (m, e) => toasts.push({ m, e: !!e }), navigate: route => routes.push(route), renderRoute: () => {},
    api: async (path, options) => { requests.push({ path, options }); const key = Object.keys(responses).find(prefix => path.startsWith(prefix)); if (!key) throw new Error('unexpected ' + path); const value = responses[key]; if (value instanceof Error) throw value; return typeof value === 'function' ? value(path, options) : structuredClone(value); },
    document: { addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); }, activeElement: { id: 'inv-f-stock_qty', selectionStart: 1, selectionEnd: 1 }, getElementById: id => ({ focus: () => focused.push(id), setSelectionRange() {} }) },
    window: { scrollY: 0, scrollTo() {} }, setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout: () => {},
    crypto: { randomUUID: () => '22222222-2222-4222-8222-222222222222' }, structuredClone, JSON, Date, Math, Number, String, Set, Map, Promise, Array, Object, URLSearchParams, encodeURIComponent, Intl
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  // Like the shell's router: the route is set before the workspace renders, and the product page only paints on its own route.
  const render = (view, params = {}) => { const query = new URLSearchParams(params).toString(); context.S.route = 'inventory/' + view + (query ? '?' + query : ''); return context.renderInventoryWorkspace({ view, params: new URLSearchParams(params), requestId: 1 }); };
  const action = (name, dataset = {}) => context.invAction({ dataset: { invAction: name, ...dataset }, closest: () => null });
  return { context, page, requests, toasts, routes, listeners, timers, focused, render, action, INV: () => vm.runInContext('INV', context) };
}

test('the UI template, build and packaging wire the inventory module in and embed it safely', () => {
  assert.match(template, /__INVENTORY_UI_STYLES__/); assert.match(template, /__INVENTORY_UI_CODE__/);
  assert.match(template, /inventory\\\/\(makes\|make\|model\|product\|queue\)/);
  assert.match(template, /S\.meta\.inventory\?\.canRead===true/);
  assert.match(template, /type==='inventory'[^;]*renderInventoryWorkspace/);
  assert.match(template, /pauseInventoryView\(\)/);
  assert.match(template, /'admin\/inventory':'records\/parts'/, 'the existing table route keeps working');
  assert.match(build, /\['inventory','INVENTORY'\]/); assert.match(build, /\(\?:INVENTORY\|/); assert.match(build, /\|PIPELINE\|OVERSIGHT\)_UI_/);
  const pkg = readFileSync(new URL('../scripts/package-upload.mjs', import.meta.url), 'utf8');
  for (const name of ['inventory.js', 'src/inventory-ui.js', 'src/inventory-ui.css', 'inventory-schema.sql']) assert.ok(pkg.includes(`'${name}'`), name);
  assert.doesNotMatch(source, /<\/script/i); assert.doesNotMatch(css, /<\/style/i);
  assert.doesNotMatch(source, /\bon[a-z]+=["']/i, 'no inline event handlers (CSP is nonce-only)');
  assert.doesNotMatch(source, /\beval\(|new Function\(|innerHTML\s*\+=|document\.write/);
  assert.match(css, /@media \(max-width:560px\)/); assert.match(css, /prefers-reduced-motion/);
  if (existsSync(new URL('../src/ui.js', import.meta.url))) {
    const built = readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');
    assert.doesNotMatch(built, /__INVENTORY_UI_(?:CODE|STYLES)__/); assert.match(built, /renderInventoryWorkspace/); assert.match(built, /\.inv-make/);
  }
});

test('the makes grid and publish queue render server data with the sync-off notice and a disabled publish button', async t => {
  const data = await serverData(); t.after(() => data.close());
  const box = sandbox({ responses: { '/api/inventory/makes': data.makes, '/api/inventory/queue': data.queue } });
  await box.render('makes');
  assert.match(box.page.innerHTML, /Website sync is off until the owner approves it\./);
  assert.match(box.page.innerHTML, /class="inv-make" data-route="inventory\/make\?make=acura"/);
  assert.match(box.page.innerHTML, /Refresh index/);
  assert.doesNotMatch(box.page.innerHTML, /<img src=x|<script>alert/);
  await box.render('queue');
  assert.match(box.page.innerHTML, /Website sync is off until the owner approves it\./);
  assert.match(box.page.innerHTML, /<button type="button" class="btn" disabled aria-disabled="true"[^>]*><i data-icon="link"><\/i>Publish to website<\/button>/);
  assert.doesNotMatch(box.page.innerHTML, /data-inv-action="publish"/, 'the queue offers no active publish control while sync is off');
});

test('the product page escapes catalog text and view-only users get no edit controls', async t => {
  const data = await serverData(); t.after(() => data.close());
  const box = sandbox({ responses: { '/api/inventory/products/p-xss': data.xss } });
  await box.render('product', { id: 'p-xss' });
  assert.doesNotMatch(box.page.innerHTML, /<img src=x|<script>alert/);
  assert.match(box.page.innerHTML, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  const viewer = sandbox({ responses: { '/api/inventory/products/p-cl-97': data.staffProduct }, inventory: { canRead: true, canEdit: false, canRefreshIndex: false } });
  await viewer.render('product', { id: 'p-cl-97' });
  assert.doesNotMatch(viewer.page.innerHTML, /data-inv-action="edit"/);
  assert.match(viewer.page.innerHTML, /Website preview/);
  await viewer.action('edit');
  assert.equal(viewer.INV().mode, 'view', 'edit cannot be forced on without server permission');
});

test('edit mode makes every field on every tab editable, validates, and saves only changed fields', async t => {
  const data = await serverData(); t.after(() => data.close());
  let saved = null;
  const box = sandbox({ responses: {
    '/api/inventory/products/p-cl-97': data.product,
    '/api/inventory/edits': (path, options) => { saved = options.body; return { ok: true, changed: Object.keys(options.body.changes), view: { ...structuredClone(data.product), revision: 1 } }; }
  } });
  await box.render('product', { id: 'p-cl-97' });
  assert.match(box.page.innerHTML, /data-inv-action="edit"/);
  assert.match(box.page.innerHTML, /role="tablist"/);
  await box.action('edit');
  assert.equal(box.INV().mode, 'edit');
  assert.match(box.page.innerHTML, /Save changes/); assert.match(box.page.innerHTML, /data-inv-action="cancel-edit"/);
  const fieldKeys = new Set(data.product.fields.map(field => field.key));
  for (const field of INVENTORY_FIELDS) if (!field.minRank || field.minRank <= 4) assert.ok(fieldKeys.has(field.key), field.key);
  let checked = 0;
  for (const [tab] of INVENTORY_TABS) {
    if (tab === 'history') continue;
    await box.action('tab', { tab });
    for (const field of data.product.fields.filter(field => field.tab === tab)) {
      if (field.type === 'specs') { assert.match(box.page.innerHTML, /data-inv-spec="0"/); assert.match(box.page.innerHTML, /data-inv-action="spec-add"/); continue; }
      if (field.type === 'images') { assert.match(box.page.innerHTML, /data-inv-image="0"/); assert.match(box.page.innerHTML, /data-inv-action="image-add"/); continue; }
      assert.match(box.page.innerHTML, new RegExp(`data-inv-field="${field.key}"`), `${tab}: ${field.key} is editable`);
      checked++;
    }
  }
  assert.equal(checked + 2, data.product.fields.length, 'every visible field was found as an editable control');
  await box.action('tab', { tab: 'pricing' });
  const priceInput = { dataset: { invField: 'price_cents' }, value: '1049.50', type: 'number' };
  for (const fn of box.listeners.change) fn({ target: { closest: selector => selector.includes('data-inv-field') ? priceInput : null } });
  assert.equal(box.INV().draft.price_cents, 104950, 'committed input is read into the draft');
  assert.equal(box.timers.length, 1, 'a committed change schedules one repaint'); box.timers.shift()();
  assert.match(box.page.innerHTML, /\$1,049\.50/, 'the product preview follows the draft');
  assert.match(box.page.innerHTML, /<span data-inv-dirty> \(1\)<\/span>/);
  assert.deepEqual(box.focused, ['inv-f-stock_qty'], 'focus returns to the control the user moved to');
  const INV = box.INV();
  INV.draft.price_cents = -1; INV.draft.year_from = 2001; INV.draft.year_to = 1999; INV.draft.slug = 'Bad Slug';
  await box.action('save');
  assert.equal(saved, null, 'invalid drafts are not sent');
  assert.match(box.page.innerHTML, /Fix the highlighted fields before saving/);
  assert.ok(INV.errors.price_cents && INV.errors.year_to && INV.errors.slug);
  INV.draft.price_cents = 99900; INV.draft.year_from = data.product.values.year_from; INV.draft.year_to = data.product.values.year_to; INV.draft.slug = data.product.values.slug;
  INV.draft.specs.push({ name: 'Mileage', value: '80,000 miles' });
  await box.action('save');
  assert.deepEqual(Object.keys(saved.changes).sort(), ['price_cents', 'specs']);
  assert.equal(saved.productId, 'p-cl-97'); assert.equal(saved.expectedRevision, 0); assert.match(saved.requestId, /^[0-9a-f-]{36}$/);
  assert.equal(box.INV().mode, 'view');
  assert.match(box.toasts.at(-1).m, /Website sync is off until the owner approves it/);
});

test('the website preview mirrors the public product page layout', async t => {
  const data = await serverData(); t.after(() => data.close());
  const box = sandbox({ responses: { '/api/inventory/products/p-cl-97': data.product } });
  await box.render('product', { id: 'p-cl-97' });
  await box.action('toggle-preview');
  const html = box.page.innerHTML;
  assert.match(html, /aria-pressed="true"/);
  for (const text of ['Brands', 'Acura Parts', '90 Days', '$240 flat-rate shipping per part', 'Product details', 'Part category', 'Listed quantity']) assert.ok(html.includes(text), text);
  assert.match(html, /1997 Acura CL Engine - 2\.2L/);
});
