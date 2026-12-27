import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { SOURCE_COLUMNS } from '../src/schema.js';
import { listRecords, readRecord } from '../src/data.js';
import { withMemberAccess } from '../src/team-controls.js';

// Synthetic accounts and records only.
const SUPPORT = { id: 'ap-support', name: 'Fixture Support', role: 'staff', is_active: 1 };
const MANAGER = { id: 'ap-support-mgr', name: 'Fixture Manager', role: 'manager', is_active: 1 };
const SCHEMAS = ['schema.sql', 'ai-schema.sql', 'manual-records-schema.sql', 'routing-schema.sql', 'crm-schema.sql', 'collaboration-schema.sql', 'oversight-schema.sql', 'pipeline-schema.sql', 'dashboards-schema.sql'];

function fixture(t) {
  const source = new DatabaseSync(':memory:'), ops = new DatabaseSync(':memory:');
  t.after(() => { source.close(); ops.close(); });
  for (const [table, columns] of Object.entries(SOURCE_COLUMNS)) source.exec(`CREATE TABLE "${table}" (${columns.map(c => '"' + c.key + '" ' + (c.sqlType || 'TEXT')).join(',')})`);
  for (const file of SCHEMAS) ops.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  const insert = (db, table, row) => { const k = Object.keys(row); db.prepare(`INSERT INTO "${table}" (${k.map(x => '"' + x + '"').join(',')}) VALUES(${k.map(() => '?').join(',')})`).run(...Object.values(row)); };
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
  for (const p of [SUPPORT, MANAGER]) insert(source, 'users', { ...p, email: p.id + '@example.invalid' });
  insert(source, 'tickets', { id: 'ticket-1', number: 'T-1', subject: 'Engine noise', status: 'open', created_at: now, updated_at: now });
  insert(source, 'tickets', { id: 'ticket-2', number: 'T-2', subject: 'Late delivery', status: 'open', created_at: now, updated_at: now });
  const bind = db => ({ prepare(query) { const bound = values => ({ bind: (...params) => bound(params), async first() { return db.prepare(query).get(...values) || null; }, async all() { return { results: db.prepare(query).all(...values) }; }, async run() { return { meta: { changes: db.prepare(query).run(...values).changes } }; } }); return bound([]); } });
  return { env: { OPS: bind(ops), READ: bind(source) }, ops };
}

test('a Limited support agent lists and opens only the tickets assigned to them; others read as not found', async t => {
  const f = fixture(t);
  f.ops.prepare("INSERT INTO record_state(module,record_id,status,assigned_to,updated_at) VALUES('tickets','ticket-2','in_progress',?,?)").run(SUPPORT.id, new Date().toISOString());
  const before = await listRecords(f.env, withMemberAccess(f.env, SUPPORT), 'tickets', new URLSearchParams());
  assert.equal(before.total, 1, 'an agent with no saved access level is Limited by default');
  f.ops.prepare("INSERT INTO ops_member_access(user_id,access_level,assistant_enabled,revision,updated_by,updated_at) VALUES(?,'all',1,1,'fixture',?)").run(SUPPORT.id, new Date().toISOString());
  assert.equal((await listRecords(f.env, withMemberAccess(f.env, SUPPORT), 'tickets', new URLSearchParams())).total, 2, 'All access sees every ticket');
  f.ops.prepare('DELETE FROM ops_member_access WHERE user_id=?').run(SUPPORT.id);
  f.ops.prepare("INSERT INTO ops_member_access(user_id,access_level,assistant_enabled,revision,updated_by,updated_at) VALUES(?,'limited',1,1,'fixture',?)").run(SUPPORT.id, new Date().toISOString());
  const agent = withMemberAccess(f.env, SUPPORT);
  const after = await listRecords(f.env, agent, 'tickets', new URLSearchParams('scope=all'));
  assert.deepEqual(after.rows.map(r => String(r.id)), ['ticket-2']);
  assert.equal(String((await readRecord(f.env, agent, 'tickets', 'ticket-2')).id), 'ticket-2');
  await assert.rejects(readRecord(f.env, agent, 'tickets', 'ticket-1'), e => e.status === 404);
  assert.equal((await listRecords(f.env, withMemberAccess(f.env, MANAGER), 'tickets', new URLSearchParams())).total, 2, 'managers always see everything');
});
