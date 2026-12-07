#!/usr/bin/env node
/**
 * One-command admin portal setup.
 *
 *   npm run setup:admin              # check only: settings, database, pending storage (writes nothing)
 *   npm run setup:admin -- --apply   # also run every admin storage migration, in dependency order
 *
 * Settings are read from the process environment, then `.env.local`, then `.env` (the same
 * precedence as Next.js). Only setting NAMES are printed, never their values.
 *
 * Every migration below is idempotent (CREATE ... IF NOT EXISTS / ADD COLUMN IF NOT EXISTS),
 * so `--apply` is safe to re-run after a failure. It never creates staff accounts, never sets
 * passwords and never copies or deletes business records.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url))

/**
 * Tables that the storefront creates before the admin portal is set up. The admin migrations
 * add columns to them and reference them, but never create them.
 */
export const PREREQUISITE_TABLES = ['orders', 'leads']

/**
 * Admin storage migrations in the order they must run.
 * - `needs`: tables that must already exist (a prerequisite or created by an earlier step).
 * - `marks`: table/column checks that show the step has been applied, used for the report only.
 */
export const MIGRATIONS = [
  { script: 'migrate-staff-payments.mjs', label: 'Team directory and payment methods', needs: [], marks: [{ table: 'staff_members' }, { table: 'payment_gateways' }] },
  { script: 'migrate-payment-gateway-fields.mjs', label: 'Payment method instructions and links', needs: ['payment_gateways'], marks: [{ table: 'payment_gateways', column: 'envVarsRequired' }] },
  { script: 'migrate-followup.mjs', label: 'Quote and order follow-up fields', needs: ['leads', 'orders'], marks: [{ table: 'leads', column: 'part_option' }, { table: 'orders', column: 'stripe_session_id' }] },
  { script: 'migrate-live-chat.mjs', label: 'Live chat inbox', needs: [], marks: [{ table: 'chat_conversations' }, { table: 'chat_messages' }] },
  { script: 'migrate-manual-products.mjs', label: 'Products added in the admin', needs: [], marks: [{ table: 'manual_products' }] },
  { script: 'migrate-merchant.mjs', label: 'Google Merchant feed and price fixes', needs: [], marks: [{ table: 'product_overrides' }, { table: 'merchant_feed_snapshots' }] },
  { script: 'migrate-staff-access.mjs', label: 'Staff access levels, invitations and audit', needs: ['staff_members'], marks: [{ table: 'staff_members', column: 'access_level' }, { table: 'staff_invites' }, { table: 'staff_access_events' }] },
  { script: 'migrate-admin-commands.mjs', label: 'AI command approvals and audit', needs: [], marks: [{ table: 'admin_commands' }, { table: 'admin_command_events' }] },
  { script: 'migrate-record-activity.mjs', label: 'Record activity and follow-up assignments', needs: [], marks: [{ table: 'record_activity' }, { table: 'followup_assignments' }] },
  { script: 'migrate-work-routing.mjs', label: 'Work routing and staff presence', needs: ['chat_messages'], marks: [{ table: 'work_routing_settings' }, { table: 'chat_messages', column: 'is_bot' }] },
  { script: 'migrate-crm.mjs', label: 'CRM contacts, tasks and notes', needs: [], marks: [{ table: 'crm_contacts' }, { table: 'crm_tasks' }] },
  { script: 'migrate-crm-sync.mjs', label: 'CRM matching runs', needs: [], marks: [{ table: 'crm_sync_runs' }] },
  { script: 'migrate-knowledge.mjs', label: 'Knowledge articles', needs: [], marks: [{ table: 'knowledge_articles' }] },
  { script: 'migrate-product-editor.mjs', label: 'Product editor drafts and publishing', needs: ['manual_products'], marks: [{ table: 'product_editor_drafts' }, { table: 'product_publication_links' }] },
  { script: 'migrate-fulfillment.mjs', label: 'Fulfillment and shipment emails', needs: ['orders'], marks: [{ table: 'fulfillment_settings' }, { table: 'order_shipments' }] },
  { script: 'migrate-order-operations.mjs', label: 'Order operations, suppliers and purchase orders', needs: ['orders'], marks: [{ table: 'order_ops_orders' }, { table: 'order_ops_suppliers' }] },
  { script: 'migrate-marketing-finance.mjs', label: 'Marketing spend and budgets', needs: [], marks: [{ table: 'marketing_ledger' }, { table: 'marketing_sync_settings' }] },
  { script: 'migrate-content-studio.mjs', label: 'Content studio', needs: [], marks: [{ table: 'content_studio_runs' }] },
]

const isSet = (env, name) => typeof env[name] === 'string' && env[name].trim() !== ''
const anySet = (env, ...names) => names.some((name) => isSet(env, name))

function httpsOrigin(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password
  } catch {
    return false
  }
}

/**
 * Evaluate settings without exposing values.
 * @param {Record<string, string | undefined>} env Environment to check, such as `process.env`.
 * @param {{ ownerPasswordSaved?: boolean }} [options] `ownerPasswordSaved` is true when the
 *   database already holds a saved owner password, which makes ADMIN_PASSWORD optional.
 * @returns {{ level: 'required' | 'recommended' | 'optional', name: string, ok: boolean, purpose: string, problem?: string }[]}
 *   One entry per setting or group. Levels: required (sign-in fails without it), recommended
 *   (a feature is off without it), optional. `problem` explains a misconfiguration, never a value.
 */
export function checkSettings(env, { ownerPasswordSaved = false } = {}) {
  const checks = []
  const add = (level, name, ok, purpose, problem) => checks.push({ level, name, ok, purpose, ...(ok || !problem ? {} : { problem }) })

  add('required', 'DATABASE_URL', isSet(env, 'DATABASE_URL'), 'Every admin page and these migrations')

  const secretName = isSet(env, 'BETTER_AUTH_SECRET') ? 'BETTER_AUTH_SECRET' : 'ADMIN_SESSION_SECRET'
  const secret = env[secretName]?.trim() ?? ''
  add('required', 'BETTER_AUTH_SECRET (or ADMIN_SESSION_SECRET)', secret.length >= 32, 'Signs admin, staff and customer sessions',
    secret ? `${secretName} is shorter than 32 characters; generate one with: openssl rand -base64 32` : undefined)

  add(ownerPasswordSaved ? 'optional' : 'required', 'ADMIN_PASSWORD', isSet(env, 'ADMIN_PASSWORD') || ownerPasswordSaved,
    ownerPasswordSaved
      ? 'Owner password is already saved in the database; this is only a fallback'
      : 'First owner sign-in (change it later in Admin > Security)')

  add('optional', 'ADMIN_EMAIL', true, isSet(env, 'ADMIN_EMAIL')
    ? 'Owner sign-in email'
    : 'Owner sign-in email; unset, so the default Info@Allusedautopartswarehouse.com is used')

  const publicUrl = env.AUAPW_PUBLIC_URL || env.BETTER_AUTH_URL
  add('recommended', 'AUAPW_PUBLIC_URL', Boolean(publicUrl) && httpsOrigin(publicUrl), 'Staff invitation links and GitHub sign-in callback',
    publicUrl ? 'Must be an https:// URL without a username or password' : undefined)
  add('recommended', 'RESEND_API_KEY', isSet(env, 'RESEND_API_KEY'), 'Order, quote, invitation and password-reset emails')
  add('recommended', 'EMAIL_FROM (or RESEND_EMAIL_DOMAIN / ADMIN_RESET_FROM)', anySet(env, 'EMAIL_FROM', 'RESEND_EMAIL_DOMAIN', 'ADMIN_RESET_FROM'), 'Sender for customer and staff email; must be a domain verified in Resend')
  add('recommended', 'ADMIN_RESET_SECRET', isSet(env, 'ADMIN_RESET_SECRET'), '"Forgot password" codes for the owner account')
  add('recommended', 'CRON_SECRET', isSet(env, 'CRON_SECRET'), 'Daily report, CRM, fulfillment and marketing jobs')
  add('recommended', 'BLOB_READ_WRITE_TOKEN', isSet(env, 'BLOB_READ_WRITE_TOKEN'), 'Catalog spreadsheet uploads')

  const github = ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'GITHUB_ADMIN_ALLOWED_IDS']
  const githubSet = github.filter((name) => isSet(env, name))
  const idsValid = !isSet(env, 'GITHUB_ADMIN_ALLOWED_IDS') ||
    env.GITHUB_ADMIN_ALLOWED_IDS.split(',').map((id) => id.trim()).filter(Boolean).every((id) => /^\d+$/.test(id))
  const githubProblem = githubSet.length > 0 && githubSet.length < github.length
    ? `Partly configured; also set ${github.filter((name) => !githubSet.includes(name)).join(', ')}`
    : !idsValid ? 'GITHUB_ADMIN_ALLOWED_IDS must be comma-separated numeric GitHub account IDs, not usernames' : undefined
  add('optional', 'GitHub sign-in (GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, GITHUB_ADMIN_ALLOWED_IDS)',
    githubSet.length === github.length && idsValid, 'Optional "Continue with GitHub" button for allow-listed owners', githubProblem)
  add('optional', 'AI_GATEWAY_API_KEY', anySet(env, 'AI_GATEWAY_API_KEY', 'VERCEL_OIDC_TOKEN'), 'Admin AI assistant (Vercel AI Gateway)')
  add('optional', 'STRIPE_SECRET_KEY', isSet(env, 'STRIPE_SECRET_KEY'), 'Card payments at checkout')

  return checks
}

/**
 * Describe the target database for output without credentials.
 * @param {string} connectionString A PostgreSQL connection URL.
 * @returns {string} `host[:port]/database`, or a generic phrase when the URL cannot be parsed.
 */
export function describeDatabase(connectionString) {
  try {
    const url = new URL(connectionString)
    return `${url.hostname}${url.port ? `:${url.port}` : ''}${url.pathname || ''}`
  } catch {
    return 'the configured database'
  }
}

/**
 * Classify each migration as applied or pending.
 * @param {Set<string>} existing Names of existing public tables (`table`) and columns (`table.column`).
 * @returns {(typeof MIGRATIONS[number] & { applied: boolean })[]} Every migration, in run order,
 *   with `applied` true when all of its marker tables and columns exist.
 */
export function migrationStatus(existing) {
  return MIGRATIONS.map((step) => ({
    ...step,
    applied: step.marks.every(({ table, column }) => existing.has(column ? `${table}.${column}` : table)),
  }))
}

async function readSchema(client) {
  const tables = await client.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`)
  const columns = await client.query(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'`)
  const existing = new Set(tables.rows.map((row) => row.table_name))
  for (const row of columns.rows) existing.add(`${row.table_name}.${row.column_name}`)
  return existing
}

async function ownerPasswordSaved(client, existing) {
  if (!existing.has('admin_security_settings.password_hash')) return false
  const result = await client.query('SELECT password_hash IS NOT NULL AS saved FROM public.admin_security_settings WHERE id = 1')
  return Boolean(result.rows[0]?.saved)
}

function printSettings(checks, log) {
  const icon = (check) => (check.ok ? 'ok  ' : check.level === 'required' ? 'FAIL' : check.level === 'recommended' ? 'warn' : '--  ')
  log('\nSettings (names only, values are never printed)')
  for (const check of checks) {
    log(`  [${icon(check)}] ${check.name} - ${check.purpose}`)
    if (check.problem) log(`         ${check.problem}`)
  }
}

function runStep(step, env) {
  return spawnSync(process.execPath, [path.join(SCRIPTS_DIR, step.script)], { env, stdio: 'inherit' })
}

/**
 * Run the setup.
 * @param {object} [options] All optional; defaults run against the real process and database.
 * @param {string[]} [options.argv] Command-line arguments; `--apply` runs the migrations.
 * @param {Record<string, string | undefined>} [options.env] Settings to use, default `process.env`.
 * @param {(line: string) => void} [options.log] Output writer, default `console.log`.
 * @param {(connectionString: string) => Promise<{ query: Function, end: Function }>} [options.connect]
 *   Opens a database client; defaults to a `pg` client. Injected in tests.
 * @param {(step: typeof MIGRATIONS[number], env: object) => { status: number | null, error?: Error }} [options.run]
 *   Runs one migration script; defaults to a child Node process. Injected in tests.
 * @returns {Promise<number>} Process exit code: 0 when ready (or only migrations are pending in
 *   check mode), 1 when something needs attention.
 */
export async function main({ argv = process.argv.slice(2), env = process.env, log = console.log, connect, run = runStep } = {}) {
  const apply = argv.includes('--apply')
  log(`AUAPW admin portal setup (${apply ? 'apply' : 'check only; add --apply to run migrations'})`)

  if (!isSet(env, 'DATABASE_URL')) {
    printSettings(checkSettings(env), log)
    log('\nSet DATABASE_URL (in your hosting settings or a local .env.local) and run this again.')
    return 1
  }

  let client
  try {
    client = connect ? await connect(env.DATABASE_URL) : await connectPg(env.DATABASE_URL)
  } catch (error) {
    printSettings(checkSettings(env), log)
    log(`\nCould not connect to ${describeDatabase(env.DATABASE_URL)} (${error?.code || 'connection failed'}). Check DATABASE_URL and network access.`)
    return 1
  }

  try {
    let existing = await readSchema(client)
    const checks = checkSettings(env, { ownerPasswordSaved: await ownerPasswordSaved(client, existing) })
    printSettings(checks, log)

    log(`\nDatabase: ${describeDatabase(env.DATABASE_URL)}`)
    const missingBase = PREREQUISITE_TABLES.filter((table) => !existing.has(table))
    if (missingBase.length) {
      log(`  Missing storefront tables: ${missingBase.join(', ')}.`)
      log('  These come from the storefront database setup, not from this script. Point DATABASE_URL at the')
      log('  production (or a restored copy of the) storefront database, then run this again.')
      return 1
    }

    let status = migrationStatus(existing)
    const pending = status.filter((step) => !step.applied)
    log(`\nAdmin storage (${status.length - pending.length} of ${status.length} look applied)`)
    for (const step of status) log(`  [${step.applied ? 'ok  ' : 'todo'}] ${step.label} (${step.script})`)

    const requiredMissing = checks.filter((check) => check.level === 'required' && !check.ok)

    if (!apply) {
      log('')
      if (pending.length) log('Run `npm run setup:admin -- --apply` to create the missing storage. It is safe to re-run.')
      if (requiredMissing.length) log(`Sign-in will not work until these are set: ${requiredMissing.map((c) => c.name).join(', ')}.`)
      if (!pending.length && !requiredMissing.length) log('Admin portal is set up. Sign in at /admin/login.')
      return requiredMissing.length ? 1 : 0
    }

    // Run every step, applied or not: each is idempotent and later releases may add columns
    // to tables that already exist.
    await client.end().catch(() => undefined)
    client = undefined
    log(`\nApplying ${MIGRATIONS.length} migrations to ${describeDatabase(env.DATABASE_URL)}`)
    for (const [index, step] of MIGRATIONS.entries()) {
      log(`\n(${index + 1}/${MIGRATIONS.length}) ${step.label}`)
      const result = run(step, env)
      if (result.error || result.status !== 0) {
        log(`\nStopped: ${step.script} did not complete. Earlier steps are kept. Fix the error above and run`)
        log('`npm run setup:admin -- --apply` again; completed steps are skipped safely.')
        return 1
      }
    }

    client = connect ? await connect(env.DATABASE_URL) : await connectPg(env.DATABASE_URL)
    existing = await readSchema(client)
    status = migrationStatus(existing)
    const stillPending = status.filter((step) => !step.applied)
    if (stillPending.length) {
      log(`\nMigrations ran, but these still look incomplete: ${stillPending.map((step) => step.script).join(', ')}`)
      return 1
    }
    log('\nAll admin storage is ready.')
    if (requiredMissing.length) {
      log(`Before signing in, set: ${requiredMissing.map((c) => c.name).join(', ')}.`)
      return 1
    }
    log('Sign in at /admin/login, then open Admin > Settings & Health to confirm every check.')
    return 0
  } finally {
    await client?.end().catch(() => undefined)
  }
}

/**
 * Fill unset variables from env files. The real environment and earlier files win.
 * @param {Record<string, string | undefined>} env Environment object to update in place.
 * @param {string[]} files Env file paths in priority order; missing files are skipped.
 * @returns {Record<string, string | undefined>} The same `env` object, updated.
 */
export function loadEnvFiles(env, files) {
  for (const file of files) {
    if (!existsSync(file)) continue
    for (const [name, value] of Object.entries(parseEnv(readFileSync(file, 'utf8')))) {
      if (env[name] === undefined) env[name] = value
    }
  }
  return env
}

async function connectPg(connectionString) {
  const { default: pg } = await import('pg')
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10_000 })
  await client.connect()
  return client
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  loadEnvFiles(process.env, ['.env.local', '.env'])
  process.exitCode = await main()
}
