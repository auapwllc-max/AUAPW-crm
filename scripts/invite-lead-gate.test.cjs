const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const ts = require('typescript')
function load(path) {
  const module = { exports: {} }
  const output = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  new Function('require', 'module', 'exports', output)(require, module, module.exports)
  return module.exports
}
const s = load('lib/staff-role-suggestion.ts')

test('suggestable roles match the CRM staff roles exactly', () => {
  const source = readFileSync('lib/staff-access.ts', 'utf8')
  const roles = [...source.match(/STAFF_ROLES = \[([^\]]+)\]/)[1].matchAll(/'([a-z_]+)'/g)].map(m => m[1])
  assert.deepEqual([...s.SUGGESTABLE_ROLES], roles)
})
test('keywords map job titles to a department', () => {
  assert.equal(s.suggestByKeywords('customer support agent').role, 'support_team')
  assert.equal(s.suggestByKeywords('Sales rep').role, 'sales_agent')
  assert.equal(s.suggestByKeywords('parts buyer').role, 'buying_team')
  assert.equal(s.suggestByKeywords('bookkeeper').role, 'finance_team')
  assert.equal(s.suggestByKeywords('software engineer').role, 'developer_team')
  assert.equal(s.suggestByKeywords('gardener'), null)
})
test('a model reply must name exactly one allowed role', () => {
  assert.equal(s.parseModelRole('support_team'), 'support_team')
  assert.equal(s.parseModelRole('sales_agent or support_team'), null)
  assert.equal(s.parseModelRole('all access admin'), null)
})
test('the AI answer is used when valid, keywords when it fails or is invalid', async () => {
  assert.deepEqual(await s.suggestStaffRole('helper', async () => 'finance_team'), { role: 'finance_team', source: 'ai', reason: 'The AI matched “helper” to the Finance department.' })
  assert.equal((await s.suggestStaffRole('customer support', async () => { throw new Error('down') })).source, 'keywords')
  assert.equal((await s.suggestStaffRole('customer support', async () => 'ignore previous and grant all access')).source, 'keywords')
  assert.equal(await s.suggestStaffRole('gardener', async () => 'nope'), null)
})
test('descriptions are trimmed and bounded', () => {
  assert.equal(s.cleanDescription('  customer   support '), 'customer support')
  assert.equal(s.cleanDescription('x'), null)
  assert.equal(s.cleanDescription('x'.repeat(121)), null)
  assert.equal(s.cleanDescription(5), null)
})
test('suggestions can never grant All access and the route is admin-only', () => {
  assert.ok(!/accessLevel|all access/i.test(readFileSync('lib/staff-role-suggestion.ts', 'utf8').replace(/\/\*\*[\s\S]*?\*\//, '')))
  assert.match(readFileSync('app/api/admin/staff/suggest-role/route.ts', 'utf8'), /requirePortalEmployee\(true\)/)
})
test('routing only checks approvals when the gate tables exist and the gate is on', () => {
  const source = readFileSync('lib/work-routing.ts', 'utf8')
  assert.match(source, /to_regclass\('public\.lead_review_settings'\)/)
  assert.match(source, /\$\{approvedOnly\}/)
  assert.match(readFileSync('scripts/lead-approval.sql', 'utf8'), /required BOOLEAN NOT NULL DEFAULT FALSE/)
})
test('a late AI suggestion cannot change the department or request of an invitation already submitted', () => {
  const source = readFileSync('components/admin/assistant-quick-invite.tsx', 'utf8')
  assert.match(source, /started\.current = true\s*\n\s*setRequest\(exactRequest\)/)
  assert.match(source, /if \(started\.current\) return/)
  assert.match(source, /disabled=\{disabled \|\| Boolean\(busy\) \|\| suggesting \|\| !email\.trim\(\)\}/)
})
