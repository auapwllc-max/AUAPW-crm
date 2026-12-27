const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readdirSync, writeFileSync, mkdtempSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')

const load = () => import('./setup-admin.mjs')

const SECRET = 'S3cret-value-that-must-never-be-printed-0123456789'
const fullEnv = {
  DATABASE_URL: 'postgresql://owner:db-password@db.example.com:5432/auapw?sslmode=require',
  BETTER_AUTH_SECRET: SECRET,
  ADMIN_PASSWORD: 'owner-password-value',
}

/** Minimal pg client double: reports the given tables/columns and records queries. */
function fakeClient({ tables = [], columns = [], passwordSaved = false } = {}) {
  const client = {
    ended: false,
    async query(sql) {
      if (sql.includes('information_schema.tables')) return { rows: tables.map((table_name) => ({ table_name })) }
      if (sql.includes('information_schema.columns')) return { rows: columns.map(([table_name, column_name]) => ({ table_name, column_name })) }
      if (sql.includes('admin_security_settings')) return { rows: [{ saved: passwordSaved }] }
      throw new Error(`unexpected query: ${sql}`)
    },
    async end() { client.ended = true },
  }
  return client
}

function allMarks(MIGRATIONS) {
  const tables = new Set(['orders', 'leads'])
  const columns = []
  for (const step of MIGRATIONS) for (const { table, column } of step.marks) {
    tables.add(table)
    if (column) columns.push([table, column])
  }
  return { tables: [...tables], columns }
}

test('every migrate-*.mjs script is part of setup, and every listed script exists', async () => {
  const { MIGRATIONS } = await load()
  const onDisk = readdirSync(__dirname).filter((name) => /^migrate-.*\.mjs$/.test(name)).sort()
  assert.deepEqual(MIGRATIONS.map((step) => step.script).sort(), onDisk)
  assert.equal(new Set(MIGRATIONS.map((step) => step.script)).size, MIGRATIONS.length)
})

test('each migration runs after the tables it depends on exist', async () => {
  const { MIGRATIONS, PREREQUISITE_TABLES } = await load()
  const available = new Set(PREREQUISITE_TABLES)
  for (const step of MIGRATIONS) {
    for (const table of step.needs) assert.ok(available.has(table), `${step.script} needs ${table} before it is created`)
    for (const { table } of step.marks) available.add(table)
  }
})

test('settings report names only and never includes values', async () => {
  const { checkSettings } = await load()
  const env = { ...fullEnv, GITHUB_CLIENT_ID: 'gh-client-id-value', GITHUB_CLIENT_SECRET: 'gh-secret-value', GITHUB_ADMIN_ALLOWED_IDS: '12345' }
  const output = JSON.stringify(checkSettings(env))
  for (const value of Object.values(env)) assert.ok(!output.includes(value), 'a setting value leaked into the report')
})

test('required settings: database, a 32+ character session secret and a first owner password', async () => {
  const { checkSettings } = await load()
  const failing = (env, options) => checkSettings(env, options).filter((c) => c.level === 'required' && !c.ok).map((c) => c.name)

  assert.deepEqual(failing(fullEnv), [])
  assert.deepEqual(failing({}), ['DATABASE_URL', 'BETTER_AUTH_SECRET (or ADMIN_SESSION_SECRET)', 'ADMIN_PASSWORD'])

  const short = checkSettings({ ...fullEnv, BETTER_AUTH_SECRET: 'too-short' }).find((c) => c.name.startsWith('BETTER_AUTH_SECRET'))
  assert.equal(short.ok, false)
  assert.match(short.problem, /shorter than 32/)

  const legacySecret = { ...fullEnv, BETTER_AUTH_SECRET: undefined, ADMIN_SESSION_SECRET: SECRET }
  assert.deepEqual(failing(legacySecret), [])

  const noPassword = { ...fullEnv, ADMIN_PASSWORD: '' }
  assert.deepEqual(failing(noPassword), ['ADMIN_PASSWORD'])
  assert.deepEqual(failing(noPassword, { ownerPasswordSaved: true }), [], 'a saved owner password makes ADMIN_PASSWORD optional')
})

test('GitHub sign-in must be fully configured with numeric account IDs', async () => {
  const { checkSettings } = await load()
  const github = (env) => checkSettings({ ...fullEnv, ...env }).find((c) => c.name.startsWith('GitHub sign-in'))

  assert.equal(github({}).ok, false)
  assert.equal(github({}).problem, undefined, 'unconfigured optional feature is not an error')
  assert.match(github({ GITHUB_CLIENT_ID: 'id' }).problem, /also set GITHUB_CLIENT_SECRET, GITHUB_ADMIN_ALLOWED_IDS/)
  assert.match(github({ GITHUB_CLIENT_ID: 'id', GITHUB_CLIENT_SECRET: 's', GITHUB_ADMIN_ALLOWED_IDS: 'octocat' }).problem, /numeric/)
  assert.equal(github({ GITHUB_CLIENT_ID: 'id', GITHUB_CLIENT_SECRET: 's', GITHUB_ADMIN_ALLOWED_IDS: '1, 22' }).ok, true)
})

test('public URL must be https without embedded credentials', async () => {
  const { checkSettings } = await load()
  const url = (value) => checkSettings({ ...fullEnv, AUAPW_PUBLIC_URL: value }).find((c) => c.name === 'AUAPW_PUBLIC_URL').ok
  assert.equal(url('https://allusedautopartswarehouse.com'), true)
  assert.equal(url('http://allusedautopartswarehouse.com'), false)
  assert.equal(url('https://user:pass@allusedautopartswarehouse.com'), false)
})

test('database description omits user name and password', async () => {
  const { describeDatabase } = await load()
  assert.equal(describeDatabase(fullEnv.DATABASE_URL), 'db.example.com:5432/auapw')
  assert.equal(describeDatabase('not a url'), 'the configured database')
})

test('without DATABASE_URL nothing connects and setup fails', async () => {
  const { main } = await load()
  let connected = false
  const code = await main({ argv: ['--apply'], env: {}, log: () => {}, connect: async () => { connected = true } })
  assert.equal(code, 1)
  assert.equal(connected, false)
})

test('missing storefront tables stop setup before any migration runs', async () => {
  const { main } = await load()
  const logs = []
  const runs = []
  const client = fakeClient({ tables: ['orders'] })
  const code = await main({ argv: ['--apply'], env: fullEnv, log: (line) => logs.push(line), connect: async () => client, run: (step) => runs.push(step) })
  assert.equal(code, 1)
  assert.deepEqual(runs, [])
  assert.ok(logs.some((line) => line.includes('Missing storefront tables: leads')))
  assert.equal(client.ended, true)
})

test('check mode reports pending storage and never runs migrations', async () => {
  const { main } = await load()
  const logs = []
  const runs = []
  const code = await main({ argv: [], env: fullEnv, log: (line) => logs.push(line), connect: async () => fakeClient({ tables: ['orders', 'leads'] }), run: (step) => runs.push(step) })
  assert.equal(code, 0)
  assert.deepEqual(runs, [])
  assert.ok(logs.some((line) => line.includes('0 of 18 look applied')))
  assert.ok(logs.some((line) => line.includes('--apply')))
  assert.ok(!logs.join('\n').includes(SECRET))
  assert.ok(!logs.join('\n').includes('db-password'))
})

test('apply runs every migration in order and verifies the result', async () => {
  const { main, MIGRATIONS } = await load()
  const runs = []
  let connections = 0
  const connect = async () => (++connections === 1 ? fakeClient({ tables: ['orders', 'leads'] }) : fakeClient(allMarks(MIGRATIONS)))
  const code = await main({ argv: ['--apply'], env: fullEnv, log: () => {}, connect, run: (step) => { runs.push(step.script); return { status: 0 } } })
  assert.equal(code, 0)
  assert.deepEqual(runs, MIGRATIONS.map((step) => step.script))
  assert.equal(connections, 2)
})

test('apply stops at the first failing migration', async () => {
  const { main, MIGRATIONS } = await load()
  const runs = []
  const logs = []
  const code = await main({
    argv: ['--apply'], env: fullEnv, log: (line) => logs.push(line),
    connect: async () => fakeClient({ tables: ['orders', 'leads'] }),
    run: (step) => { runs.push(step.script); return { status: runs.length === 3 ? 1 : 0 } },
  })
  assert.equal(code, 1)
  assert.deepEqual(runs, MIGRATIONS.slice(0, 3).map((step) => step.script))
  assert.ok(logs.some((line) => line.includes(`Stopped: ${MIGRATIONS[2].script}`)))
})

test('env files fill only unset variables, with earlier files winning', async () => {
  const { loadEnvFiles } = await load()
  const dir = mkdtempSync(path.join(tmpdir(), 'auapw-setup-'))
  const local = path.join(dir, '.env.local')
  const base = path.join(dir, '.env')
  writeFileSync(local, 'A=local\nB=local\n')
  writeFileSync(base, 'A=base\nB=base\nC=base\n')
  const env = loadEnvFiles({ B: 'real' }, [local, base, path.join(dir, 'missing')])
  assert.deepEqual(env, { A: 'local', B: 'real', C: 'base' })
})
