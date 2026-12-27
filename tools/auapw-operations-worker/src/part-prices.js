/** Part prices an agent found while sourcing (for example on car-part.com), saved on the lead or order.
 * Car-Part.com has no public price API and blocks automated access, so nothing is fetched from it:
 * the agent searches there in a new tab and types in the best offers. Stored in OPS only. */
import { rank, readRecord, eventStatement } from './data.js';
import { containsCardNumber } from './pipeline.js';

export const PART_PRICE_LIMITS = Object.freeze({ perRecord: 20, seller: 120, grade: 40, note: 300, maxCents: 10000000 });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function issue(message, status = 400, code = 'PART_PRICE_INVALID') { const error = new Error(message); error.status = status; error.code = code; error.partPrices = true; throw error; }
function actor(user) { if (!user || typeof user.id !== 'string' || !user.id) issue('Sign in to save part prices.', 401, 'PART_PRICE_UNAUTHORIZED'); if (rank(user) < 1) issue('Your account cannot save part prices.', 403, 'PART_PRICE_FORBIDDEN'); }
function moduleKey(value) { if (value !== 'leads' && value !== 'orders') issue('Part prices are saved on leads and orders.', 404, 'PART_PRICE_NOT_FOUND'); return value; }
function recordKey(value) { if (typeof value !== 'string' || !value || value.length > 200 || /[\u0000-\u001f]/.test(value)) issue('Choose a valid record.'); return value; }
function line(value, max, label, min = 0) {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : value == null ? '' : null;
  if (text === null || text.length < min || text.length > max) issue(min ? `Enter the ${label} (up to ${max} characters).` : `Keep the ${label} under ${max} characters.`);
  return text;
}
function storage(error) { if (error?.partPrices) throw error; issue('Part price storage is unavailable. Apply worktools-schema.sql to the operations database.', 503, 'PART_PRICE_STORAGE_UNAVAILABLE'); }
/** "$1,250.50", "1250" or 1250.5 -> 125050 cents. */
export function priceCents(value) {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.replace(/[$,\s]/g, '') : '';
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(text)) issue('Enter the price in dollars, for example 850 or 850.00.');
  const cents = Math.round(Number(text) * 100);
  if (cents < 1 || cents > PART_PRICE_LIMITS.maxCents) issue('Enter a price between $0.01 and $100,000.');
  return cents;
}
function view(row) {
  return { id: row.id, source: row.source, seller: row.seller, priceCents: Number(row.price_cents), miles: row.miles === null || row.miles === undefined ? null : Number(row.miles), grade: row.grade || '', note: row.note || '', by: row.created_name || '', at: row.created_at };
}
async function rows(env, module, id) {
  try { return ((await env.OPS.prepare("SELECT * FROM ops_part_prices WHERE module=? AND record_id=? AND status='active' ORDER BY price_cents,created_at LIMIT ?").bind(module, id, PART_PRICE_LIMITS.perRecord).all()).results || []).map(view); } catch (error) { storage(error); }
}

export async function listPartPrices(env, user, module, id) {
  actor(user); moduleKey(module); recordKey(id);
  await readRecord(env, user, module, id);
  const prices = await rows(env, module, id);
  return { module, recordId: id, prices, lowest: prices[0] || null };
}

export async function mutatePartPrice(env, user, input) {
  actor(user);
  if (!input || typeof input !== 'object' || Array.isArray(input)) issue('Send the part price details.');
  const allowed = input.action === 'remove' ? ['action', 'requestId', 'module', 'recordId', 'id'] : ['action', 'requestId', 'module', 'recordId', 'source', 'seller', 'price', 'miles', 'grade', 'note'];
  if (Object.keys(input).some(key => !allowed.includes(key))) issue('This request contains unsupported fields.');
  if (typeof input.requestId !== 'string' || !UUID.test(input.requestId)) issue('A valid request reference is required.');
  const module = moduleKey(input.module), id = recordKey(input.recordId);
  await readRecord(env, user, module, id);
  const time = new Date().toISOString();
  if (input.action === 'remove') {
    if (typeof input.id !== 'string' || !UUID.test(input.id)) issue('Choose a saved price.');
    try {
      await env.OPS.batch([
        env.OPS.prepare("UPDATE ops_part_prices SET status='removed' WHERE id=? AND module=? AND record_id=? AND status='active'").bind(input.id, module, id),
        eventStatement(env, user, 'part_price_removed', module, id, 'removed', 'A saved part price was removed.').statement,
      ]);
    } catch (error) { storage(error); }
    return listPartPrices(env, user, module, id);
  }
  if (input.action !== 'create') issue('Choose create or remove.');
  const source = input.source === 'other' ? 'other' : 'car-part.com';
  const seller = line(input.seller, PART_PRICE_LIMITS.seller, 'seller or yard name', 1), grade = line(input.grade, PART_PRICE_LIMITS.grade, 'grade'), note = line(input.note, PART_PRICE_LIMITS.note, 'note');
  const cents = priceCents(input.price);
  let miles = null;
  if (input.miles !== undefined && input.miles !== null && input.miles !== '') { const n = Number(String(input.miles).replace(/[,\s]/g, '')); if (!Number.isInteger(n) || n < 0 || n > 2000000) issue('Enter the miles as a whole number.'); miles = n; }
  if (containsCardNumber([seller, grade, note])) issue('Never type card numbers into the CRM.', 400, 'PART_PRICE_CARD_NUMBER');
  try {
    const prior = await env.OPS.prepare('SELECT id FROM ops_part_prices WHERE request_id=?').bind(input.requestId).first();
    if (!prior) {
      const count = await env.OPS.prepare("SELECT count(*) AS n FROM ops_part_prices WHERE module=? AND record_id=? AND status='active'").bind(module, id).first();
      if (Number(count?.n || 0) >= PART_PRICE_LIMITS.perRecord) issue(`Up to ${PART_PRICE_LIMITS.perRecord} prices can be saved on one record. Remove an old one first.`, 409, 'PART_PRICE_LIMIT');
      await env.OPS.batch([
        env.OPS.prepare('INSERT INTO ops_part_prices(id,request_id,module,record_id,source,seller,price_cents,miles,grade,note,status,created_by,created_name,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .bind(crypto.randomUUID(), input.requestId, module, id, source, seller, cents, miles, grade, note, 'active', user.id, String(user.name || 'Team member').slice(0, 200), time),
        eventStatement(env, user, 'part_price_saved', module, id, 'saved', `Part price saved from ${source}: $${(cents / 100).toFixed(2)}.`).statement,
      ]);
    }
  } catch (error) { storage(error); }
  return listPartPrices(env, user, module, id);
}
