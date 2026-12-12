const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync, existsSync } = require('node:fs')
const ts = require('typescript')

// Local fixtures only: no provider, database or production URL is contacted.
function load(file, deps = {}) {
  const output = ts.transpileModule(readFileSync(file, 'utf8'), { fileName: file, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  const resolve = name => {
    if (name in deps) return deps[name]
    if (name.startsWith('@/')) {
      const base = name.slice(2)
      const path = ['.ts', '.tsx'].map(ext => base + ext).find(existsSync)
      assert.ok(path, `unresolved ${name}`)
      return load(path, deps)
    }
    return require(name)
  }
  new Function('require', 'module', 'exports', output)(resolve, module, module.exports)
  return module.exports
}
async function environment(values, run) {
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]))
  for (const [key, value] of Object.entries(values)) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
  try { return await run() } finally { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value } }
}
const configured = { RESEND_API_KEY: 'local-test-no-network', ADMIN_RESET_FROM: undefined, EMAIL_FROM: 'AUAPW LLC <accounts@example.invalid>', RESEND_EMAIL_DOMAIN: undefined, AUAPW_PUBLIC_URL: 'https://store.example.invalid', BETTER_AUTH_URL: undefined }
const policy = load('lib/customer-account-policy.ts')

function createAccountFixture({ existing = [], delivery = { ok: true }, limits = {} } = {}) {
  const state = { invites: [], revoked: [], sends: [], limitCalls: [] }
  const counts = new Map()
  const route = load('app/api/customer/create-account/route.ts', {
    '@/emails/customer-invite': { default: function CustomerInviteEmail() { return null } },
    '@/emails/customer-account-exists': { default: function CustomerAccountExistsEmail() { return null } },
    '@/lib/mailer': { sendReactEmail: async options => { state.sends.push(options); return typeof delivery === 'function' ? delivery(options) : delivery } },
    '@/lib/customer-invites': {
      customerAccountExists: async email => existing.includes(email),
      createCustomerInvite: async email => { const token = `token-${state.invites.length + 1}`.padEnd(43, 'x'); state.invites.push({ email, token }); return token },
      revokeCustomerInvite: async token => { state.revoked.push(token) },
    },
    '@/lib/rate-limit': {
      clientIpFromHeaders: headers => headers.get('x-real-ip') || 'unknown',
      consumeRateLimit: async rule => {
        state.limitCalls.push(rule)
        const id = `${rule.bucket}|${rule.key}`
        counts.set(id, (counts.get(id) || 0) + 1)
        return counts.get(id) <= (limits[rule.bucket] ?? rule.max)
      },
    },
  })
  const request = (body, { origin = 'https://store.example.invalid', ip = '203.0.113.7' } = {}) => new Request('https://store.example.invalid/api/customer/create-account', {
    method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-real-ip': ip }, body: JSON.stringify(body),
  })
  return { post: route.POST, request, state }
}

test('create-account gives the same answer for new and existing emails and never returns the token', async () => environment(configured, async () => {
  const f = createAccountFixture({ existing: ['member@example.invalid'] })
  const fresh = await f.post(f.request({ email: 'New@Example.invalid' }))
  const member = await f.post(f.request({ email: 'member@example.invalid' }))
  assert.equal(fresh.status, 200); assert.equal(member.status, 200)
  const [freshBody, memberBody] = [await fresh.text(), await member.text()]
  assert.equal(freshBody, memberBody)
  assert.deepEqual(JSON.parse(freshBody), { message: policy.CREATE_ACCOUNT_MESSAGE })
  assert.equal(fresh.headers.get('cache-control'), 'no-store'); assert.equal(member.headers.get('cache-control'), 'no-store')
  assert.doesNotMatch(freshBody, /token-/)

  // New email: one invite for the normalized address and an invitation link on the configured origin.
  assert.deepEqual(f.state.invites.map(invite => invite.email), ['new@example.invalid'])
  const [inviteMail, existsMail] = f.state.sends
  assert.deepEqual(inviteMail.to, ['new@example.invalid']); assert.equal(inviteMail.from, configured.EMAIL_FROM); assert.equal(inviteMail.logErrors, false)
  assert.equal(inviteMail.react.props.inviteUrl, `https://store.example.invalid/sign-up?invite=${f.state.invites[0].token}`)
  assert.equal(inviteMail.react.props.expiresHours, 72)
  // Existing email: no invite, a notice with sign-in and reset links instead.
  assert.deepEqual(existsMail.to, ['member@example.invalid'])
  assert.equal(existsMail.react.props.signInUrl, 'https://store.example.invalid/sign-in')
  assert.equal(existsMail.react.props.resetUrl, 'https://store.example.invalid/forgot-password')
  assert.equal(existsMail.react.props.inviteUrl, undefined)
  assert.match(existsMail.subject, /already have an AUAPW LLC account/)
}))

test('create-account limits each IP and each email, without revealing account status', async () => environment(configured, async () => {
  assert.deepEqual(policy.CREATE_ACCOUNT_LIMITS.perEmail, { bucket: 'customer-invite:email', max: 3, windowSeconds: 3600 })
  assert.deepEqual(policy.CREATE_ACCOUNT_LIMITS.perIp, { bucket: 'customer-invite:ip', max: 10, windowSeconds: 3600 })
  const f = createAccountFixture({ existing: ['member@example.invalid'] })
  for (const email of ['new@example.invalid', 'member@example.invalid']) {
    for (let i = 0; i < 5; i++) {
      const response = await f.post(f.request({ email }, { ip: `198.51.100.${i}` }))
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), { message: policy.CREATE_ACCOUNT_MESSAGE })
    }
  }
  // Only three emails per address reach the provider; the rest are silent.
  assert.equal(f.state.sends.filter(mail => mail.to[0] === 'new@example.invalid').length, 3)
  assert.equal(f.state.sends.filter(mail => mail.to[0] === 'member@example.invalid').length, 3)
  assert.equal(f.state.invites.length, 3)

  const ip = createAccountFixture()
  for (let i = 0; i < 10; i++) assert.equal((await ip.post(ip.request({ email: `person${i}@example.invalid` }))).status, 200)
  const blocked = await ip.post(ip.request({ email: 'person10@example.invalid' }))
  assert.equal(blocked.status, 429); assert.equal(blocked.headers.get('cache-control'), 'no-store')
  assert.equal(ip.state.invites.length, 10); assert.equal(ip.state.sends.length, 10)
  // The per-email bucket is not touched once the IP is over its limit.
  assert.equal(ip.state.limitCalls.filter(rule => rule.key === 'person10@example.invalid').length, 0)
}))

test('a failed send revokes the new invitation and fails the same way for existing accounts', async () => environment(configured, async () => {
  const f = createAccountFixture({ existing: ['member@example.invalid'], delivery: { ok: false, error: 'provider says no' } })
  const fresh = await f.post(f.request({ email: 'new@example.invalid' }))
  const member = await f.post(f.request({ email: 'member@example.invalid' }))
  assert.equal(fresh.status, 503); assert.equal(member.status, 503)
  const [a, b] = [await fresh.text(), await member.text()]
  assert.equal(a, b); assert.doesNotMatch(a, /provider says no/)
  assert.deepEqual(f.state.revoked, [f.state.invites[0].token])
  const thrown = createAccountFixture({ delivery: () => { throw new Error('network down') } })
  assert.equal((await thrown.post(thrown.request({ email: 'new@example.invalid' }))).status, 503)
  assert.deepEqual(thrown.state.revoked, [thrown.state.invites[0].token])
}))

test('create-account rejects cross-origin and invalid input, ignores honeypot bots and needs email configuration', async () => environment(configured, async () => {
  const f = createAccountFixture()
  assert.equal((await f.post(f.request({ email: 'new@example.invalid' }, { origin: 'https://evil.example.invalid' }))).status, 403)
  assert.equal((await f.post(f.request({ email: 'not-an-email' }))).status, 400)
  const bot = await f.post(f.request({ email: 'new@example.invalid', website: 'https://spam.example.invalid' }))
  assert.equal(bot.status, 200); assert.deepEqual(await bot.json(), { message: policy.CREATE_ACCOUNT_MESSAGE })
  assert.equal(f.state.invites.length, 0); assert.equal(f.state.sends.length, 0); assert.equal(f.state.limitCalls.length, 0)
  for (const missing of [{ RESEND_API_KEY: undefined }, { EMAIL_FROM: 'onboarding@resend.dev' }, { AUAPW_PUBLIC_URL: 'http://store.example.invalid' }, { AUAPW_PUBLIC_URL: undefined }]) {
    await environment(missing, async () => {
      const response = await f.post(f.request({ email: 'new@example.invalid' }))
      assert.equal(response.status, 503)
      assert.doesNotMatch(await response.text(), /RESEND|EMAIL_FROM|AUAPW_PUBLIC_URL/)
    })
  }
  assert.equal(f.state.invites.length, 0); assert.equal(f.state.sends.length, 0)
}))

test('rate limiter stores only keyed hashes and blocks after the limit within one window', async () => environment({ BETTER_AUTH_SECRET: 'local-test-secret' }, async () => {
  const rows = new Map(), queries = []
  let now = 0
  const pool = { query: async (sql, args = []) => {
    queries.push({ sql, args })
    if (sql.includes('CREATE TABLE') || sql.startsWith('DELETE')) return { rows: [] }
    assert.match(sql, /ON CONFLICT \(bucket, key_hash\) DO UPDATE/)
    const id = `${args[0]}|${args[1]}`
    const row = rows.get(id)
    if (!row || row.start <= now - args[2] * 1000) rows.set(id, { start: now, hits: 1 })
    else row.hits++
    return { rows: [{ hits: rows.get(id).hits }] }
  } }
  const limiter = load('lib/rate-limit.ts', { 'server-only': {}, '@/lib/db': { pool } })
  const rule = { bucket: 'customer-invite:email', key: 'Person@Example.invalid', max: 3, windowSeconds: 3600 }
  assert.deepEqual(await Promise.all([1, 2, 3, 4].map(() => limiter.consumeRateLimit(rule))), [true, true, true, false])
  now += 3601 * 1000
  assert.equal(await limiter.consumeRateLimit(rule), true)
  const stored = queries.filter(query => query.sql.includes('INSERT')).flatMap(query => query.args.map(String))
  assert.ok(stored.every(value => !/example\.invalid/i.test(value)), 'raw email must not be stored')
  assert.equal(limiter.rateLimitKeyDigest('b', 'Person@Example.invalid'), limiter.rateLimitKeyDigest('b', 'person@example.invalid'))
  await assert.rejects(() => limiter.consumeRateLimit({ ...rule, bucket: 'bad bucket; drop' }))
  assert.equal(limiter.clientIpFromHeaders(new Headers({ 'x-forwarded-for': '203.0.113.9, 10.0.0.1' })), '203.0.113.9')
  assert.equal(limiter.clientIpFromHeaders(new Headers({ 'x-forwarded-for': '<script>' })), 'unknown')
  // A Netlify-only header is ignored off Netlify, so it cannot be spoofed to dodge the per-IP limit.
  assert.equal(limiter.clientIpFromHeaders(new Headers({ 'x-nf-client-connection-ip': '198.51.100.1', 'x-real-ip': '203.0.113.4' }), {}), '203.0.113.4')
  assert.equal(limiter.clientIpFromHeaders(new Headers({ 'x-nf-client-connection-ip': '198.51.100.1' }), {}), 'unknown')
  assert.equal(limiter.clientIpFromHeaders(new Headers({ 'x-vercel-forwarded-for': '203.0.113.5', 'x-forwarded-for': '198.51.100.9' }), {}), '203.0.113.5')
  // On Netlify only Netlify's own header counts.
  assert.equal(limiter.clientIpFromHeaders(new Headers({ 'x-nf-client-connection-ip': '203.0.113.6', 'x-forwarded-for': '198.51.100.9' }), { NETLIFY: 'true' }), '203.0.113.6')
  assert.equal(limiter.clientIpFromHeaders(new Headers({ 'x-forwarded-for': '198.51.100.9' }), { NETLIFY: 'true' }), 'unknown')
}))

test('Better Auth reset is configured for 1 hour, revokes sessions and keeps the invite gate', async () => {
  class APIError extends Error {}
  const config = load('lib/auth.ts', {
    'better-auth': { betterAuth: options => options }, 'better-auth/api': { APIError }, '@/lib/db': { pool: {} },
    '@/lib/customer-invites': { consumeCustomerInvite: async () => false },
  }).auth
  const options = config.emailAndPassword
  assert.equal(options.resetPasswordTokenExpiresIn, 3600)
  assert.equal(options.resetPasswordTokenExpiresIn, policy.PASSWORD_RESET_EXPIRES_SECONDS)
  assert.equal(options.revokeSessionsOnPasswordReset, true)
  assert.equal(options.minPasswordLength, policy.MIN_PASSWORD_LENGTH)
  assert.equal(typeof options.sendResetPassword, 'function')
  await assert.rejects(() => config.databaseHooks.user.create.before({ email: 'new@example.invalid' }, null), APIError)
  assert.match(readFileSync('components/account-email-forms.tsx', 'utf8'), /authClient\.requestPasswordReset\(/)
  assert.match(readFileSync('components/account-email-forms.tsx', 'utf8'), /authClient\.resetPassword\(/)
})

function resetFixture({ allow = true, delivery = { ok: true }, afterThrows = false } = {}) {
  const sends = [], scheduled = [], limitCalls = []
  const api = load('lib/customer-password-reset.ts', {
    'server-only': {},
    'next/server': { after: task => { if (afterThrows) throw new Error('outside request scope'); scheduled.push(task) } },
    '@/emails/customer-password-reset': { default: function CustomerPasswordResetEmail() { return null } },
    '@/lib/mailer': { sendReactEmail: async options => { sends.push(options); if (delivery instanceof Error) throw delivery; return delivery } },
    '@/lib/rate-limit': { clientIpFromHeaders: () => '203.0.113.7', consumeRateLimit: async rule => { limitCalls.push(rule); return typeof allow === 'function' ? allow(rule) : allow } },
  })
  const run = async () => { for (const task of scheduled.splice(0)) await task() }
  return { api, sends, scheduled, limitCalls, run }
}

test('customer reset email uses the configured origin, runs after the response and never throws', async () => environment(configured, async () => {
  const f = resetFixture()
  const data = { user: { email: 'member@example.invalid' }, url: 'https://forged-host.example.invalid/api/auth/reset-password/abc', token: 'resettoken1234567890abcd' }
  await f.api.sendCustomerPasswordResetEmail(data, new Request('https://store.example.invalid/api/auth/request-password-reset'))
  assert.equal(f.sends.length, 0); assert.equal(f.scheduled.length, 1)
  await f.run()
  assert.equal(f.sends.length, 1)
  const [mail] = f.sends
  assert.deepEqual(mail.to, ['member@example.invalid']); assert.equal(mail.from, configured.EMAIL_FROM); assert.equal(mail.logErrors, false)
  assert.equal(mail.react.props.resetUrl, 'https://store.example.invalid/reset-password?token=resettoken1234567890abcd')
  assert.equal(mail.react.props.expiresMinutes, 60)
  assert.match(mail.subject, /AUAPW LLC/)
  assert.deepEqual(f.limitCalls.map(rule => rule.bucket), ['customer-reset:ip', 'customer-reset:email'])

  const limited = resetFixture({ allow: rule => rule.bucket !== 'customer-reset:email', afterThrows: true })
  await limited.api.sendCustomerPasswordResetEmail(data)
  assert.equal(limited.sends.length, 0)

  const failing = resetFixture({ delivery: new Error('provider down'), afterThrows: true })
  await failing.api.sendCustomerPasswordResetEmail(data)
  assert.equal(failing.sends.length, 1)

  const unconfigured = resetFixture({ afterThrows: true })
  await environment({ AUAPW_PUBLIC_URL: undefined }, () => unconfigured.api.sendCustomerPasswordResetEmail(data))
  assert.equal(unconfigured.sends.length, 0)
}))

test('new account pages are noindex, no-referrer, private to telemetry, and reset tokens are validated', async () => {
  const jsx = (type, props) => ({ type, props: props || {} })
  const page = name => load(`app/${name}/page.tsx`, {
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '@/components/account-email-forms': { CreateAccountForm: 'CreateAccountForm', ForgotPasswordForm: 'ForgotPasswordForm', ResetPasswordForm: 'ResetPasswordForm' },
  })
  for (const name of ['create-account', 'forgot-password', 'reset-password']) {
    const { metadata } = page(name)
    assert.deepEqual(metadata.robots, { index: false, follow: false }, name)
    assert.equal(metadata.referrer, 'no-referrer', name)
    assert.match(metadata.title, /AUAPW LLC/)
  }
  const reset = page('reset-password').default
  const valid = 'A'.repeat(24)
  assert.equal((await reset({ searchParams: Promise.resolve({ token: valid }) })).props.token, valid)
  assert.equal((await reset({ searchParams: Promise.resolve({ token: valid, error: 'INVALID_TOKEN' }) })).props.token, null)
  assert.equal((await reset({ searchParams: Promise.resolve({ token: '<bad>' }) })).props.token, null)
  assert.equal((await reset({ searchParams: Promise.resolve({}) })).props.token, null)

  const privacy = load('lib/public-site-privacy.ts')
  const indexing = load('lib/indexing-policy.ts')
  for (const path of ['/create-account', '/forgot-password', '/reset-password?token=secret']) {
    assert.equal(privacy.isPrivatePortalPath(path), true, path)
    assert.ok(indexing.PRIVATE_PAGE_PREFIXES.includes(path.split('?')[0]), path)
  }
})

test('customer sign-in screens link to create-account and forgot-password', () => {
  const authForm = readFileSync('components/auth-form.tsx', 'utf8')
  assert.match(authForm, /href="\/forgot-password"[^>]*>Forgot password\?/)
  assert.match(authForm, /'\/create-account'/)
  assert.match(authForm, /'Create an account'/)
  const signUp = readFileSync('app/sign-up/page.tsx', 'utf8')
  assert.match(signUp, /Invitation required[\s\S]*href="\/create-account"[^>]*>Create an account/)
  assert.match(signUp, /href="\/forgot-password"/)
  const accountLogin = readFileSync('app/account/login/page.tsx', 'utf8')
  assert.match(accountLogin, /href="\/create-account"[^>]*>Create an account/)
  assert.match(accountLogin, /href="\/forgot-password"[^>]*>Forgot password\?/)
  // /customer/login stays a redirect to the sign-in form that carries both links.
  assert.match(readFileSync('app/customer/login/page.tsx', 'utf8'), /redirect\('\/sign-in/)
  // The forms show the shared generic messages.
  const forms = readFileSync('components/account-email-forms.tsx', 'utf8')
  assert.match(forms, /CREATE_ACCOUNT_MESSAGE/); assert.match(forms, /FORGOT_PASSWORD_MESSAGE/)
  assert.match(forms, /name="website"/)
})
