import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { createQuote, sendQuote, convertQuote, getBillingInvoice, saveInvoiceOptions, sendBrandedInvoice, recordIdCheck, startPhoneCharge, recordGatewayTransaction,
  handleBillingPublic, handleGatewayWebhook, proposeSetting, decideSetting, listSettings, namesMatch, listQuotes, validateSetting } from '../src/billing.js';
import { verifyWebhookSignature, normalizeTransaction, webhookTransactionId } from '../src/payment-gateways.js';
import { myCompliance, teamCompliance, strikesFor, complianceNotifications } from '../src/compliance.js';
import { importBankStatement, listBankLines, updateBankLine, dailyBooks, parseCsv, maskDigits, detectColumns } from '../src/finance-books.js';
import { documentEmailHtml } from '../src/billing-pages.js';

// Synthetic accounts and example.invalid addresses only.
const ADMIN = { id: 'b-admin', name: 'Fixture Admin', role: 'admin', email: 'admin@example.invalid', is_active: 1 };
const MANAGER = { id: 'b-manager', name: 'Fixture Manager', role: 'manager', email: 'manager@example.invalid', is_active: 1 };
const AGENT = { id: 'b-agent', name: 'Fixture Agent', role: 'sales', email: 'agent@example.invalid', is_active: 1 };
const OTHER = { id: 'b-other', name: 'Other Agent', role: 'sales', email: 'other@example.invalid', is_active: 1 };
const ORIGIN = 'https://portal.example.invalid';
const SECURITY = { 'x-content-type-options': 'nosniff' };
const rid = () => crypto.randomUUID();
const GATEWAY = { AUTHNET_API_LOGIN_ID: 'fixture-login', AUTHNET_TRANSACTION_KEY: 'fixture-transaction-key', AUTHNET_SIGNATURE_KEY: 'A'.repeat(128), AUTHNET_MODE: 'sandbox' };

function wrap(db) {
  return {
    prepare(sql) {
      const bound = values => ({
        bind: (...params) => bound(params),
        async first() { return db.prepare(sql).get(...values) || null; },
        async all() { return { results: db.prepare(sql).all(...values) }; },
        async run() { return { meta: { changes: Number(db.prepare(sql).run(...values).changes) } }; },
        _exec() { return db.prepare(sql).run(...values); }
      });
      return bound([]);
    },
    async batch(list) { db.exec('BEGIN'); try { const out = list.map(s => ({ success: true, meta: { changes: Number(s._exec().changes) } })); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; } }
  };
}
function fixture(t, extra = {}) {
  const ops = new DatabaseSync(':memory:');
  t.after(() => ops.close());
  for (const file of ['schema.sql', 'oversight-schema.sql', 'collaboration-schema.sql', 'pipeline-schema.sql', 'finance-schema.sql', 'billing-schema.sql']) ops.exec(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
  return { ops, env: { OPS: wrap(ops), ...extra } };
}
async function rejects(promise, status, code) { await assert.rejects(promise, e => { assert.equal(e.status, status, e.message); if (code) assert.equal(e.code, code); return true; }); }
const quoteInput = (over = {}) => ({ requestId: rid(), customerName: 'Sample Customer', customerEmail: 'buyer@example.invalid', customerPhone: '555-010-0100', vehicle: '2015 Sample Sedan',
  items: [{ description: 'Used engine 2.5L', quantity: 1, unitCents: 150000 }], shippingCents: 20000, warranty: 'Sample 90 day parts warranty', ...over });
function page(env, path, { method = 'GET', form, origin = ORIGIN } = {}) {
  const init = { method, headers: { origin } };
  if (form) { init.body = new URLSearchParams(form).toString(); init.headers['content-type'] = 'application/x-www-form-urlencoded'; }
  const url = new URL(ORIGIN + path);
  return handleBillingPublic(new Request(url, init), env, url, { security: SECURITY });
}
/** A fake Authorize.Net: records requests and answers like the real JSON API (with a byte-order mark). */
function fakeGateway(transactions = {}) {
  const calls = [];
  const fetcher = async (url, init) => {
    const body = JSON.parse(init.body); calls.push({ url, body });
    const answer = obj => new Response('﻿' + JSON.stringify({ ...obj, messages: { resultCode: 'Ok', message: [{ code: 'I00001' }] } }));
    if (body.getHostedPaymentPageRequest) return answer({ token: 'fixture-page-token' });
    if (body.getTransactionDetailsRequest) return answer({ transaction: transactions[body.getTransactionDetailsRequest.transId] });
    if (body.getUnsettledTransactionListRequest) return answer({ transactions: Object.values(transactions).map(t => ({ transId: t.transId, invoiceNumber: t.order.invoiceNumber })) });
    return new Response('{}', { status: 400 });
  };
  return { calls, fetcher };
}

test('an agent creates a branded quote, sends it, the customer accepts it and it becomes an invoice', async t => {
  const f = fixture(t);
  const { quote } = await createQuote(f.env, AGENT, quoteInput());
  assert.equal(quote.totalCents, 170000); assert.equal(quote.status, 'draft'); assert.match(quote.number, /^Q-\d{8}-[0-9A-F]{4}$/);
  // Other agents cannot see it; managers can.
  assert.equal((await listQuotes(f.env, OTHER, new URLSearchParams())).rows.length, 0);
  assert.equal((await listQuotes(f.env, MANAGER, new URLSearchParams())).rows.length, 1);
  // Without server email the customer link is returned so the agent can share it.
  const sent = await sendQuote(f.env, AGENT, quote.id, { requestId: rid() }, { origin: ORIGIN });
  assert.equal(sent.email.status, 'not_configured'); assert.match(sent.link, /^https:\/\/portal\.example\.invalid\/q\/[a-f0-9]{64}$/);
  assert.equal(sent.quote.status, 'sent', 'the link is ready to share, so the customer can accept it');
  const token = sent.link.split('/q/')[1];
  // The quote page is branded and offers acceptance only once sent.
  let res = await page(f.env, '/q/' + token); let html = await res.text();
  assert.equal(res.status, 200); assert.match(html, /All Used Auto Parts Warehouse/); assert.match(html, /\/brand\/logo\.jpg/); assert.match(res.headers.get('content-security-policy'), /form-action 'self'/);
  res = await page(f.env, '/q/' + token, { method: 'POST', form: { name: 'Sample Customer', agree: 'yes', action: 'accept' } });
  assert.match(await res.text(), /Your quote is accepted/);
  assert.equal(f.ops.prepare('SELECT status,accepted_name FROM ops_quotes').get().status, 'accepted');
  // A post from another site is refused.
  res = await page(f.env, '/q/' + token, { method: 'POST', form: { action: 'decline' }, origin: 'https://evil.example.invalid' });
  assert.equal(res.status, 403);
  const { invoiceId } = await convertQuote(f.env, AGENT, quote.id, { requestId: rid(), options: ['card_online', 'card_phone', 'zelle'] });
  const inv = await getBillingInvoice(f.env, AGENT, invoiceId);
  assert.equal(inv.invoice.totalCents, 170000); assert.deepEqual(inv.billing.options, ['card_online', 'card_phone', 'zelle']);
  await rejects(getBillingInvoice(f.env, OTHER, invoiceId), 404, 'BILLING_NOT_FOUND');
});

test('discounts over the limit and typed card numbers are refused and count as warnings', async t => {
  const f = fixture(t);
  await rejects(createQuote(f.env, AGENT, quoteInput({ discountCents: 50000 })), 403, 'BILLING_DISCOUNT_LIMIT');
  await rejects(createQuote(f.env, AGENT, quoteInput({ terms: 'Card 4111 1111 1111 1111 exp 12/29' })), 400, 'BILLING_SENSITIVE_NUMBER');
  const mine = await myCompliance(f.env, AGENT);
  assert.equal(mine.count, 2); assert.equal(mine.escalated, false);
  assert.deepEqual(mine.warnings.map(w => w.code).sort(), ['card_number_typed', 'discount_over_limit']);
  // A manager may give the larger discount.
  assert.equal((await createQuote(f.env, MANAGER, quoteInput({ discountCents: 50000 }))).quote.totalCents, 120000);
  // Nothing about the card was stored.
  assert.equal(JSON.stringify(f.ops.prepare('SELECT * FROM ops_compliance_events').all()).includes('4111'), false);
});

test('the third warning in 30 days escalates the agent to managers and administrators', async t => {
  const f = fixture(t);
  for (let i = 0; i < 2; i++) await rejects(createQuote(f.env, AGENT, quoteInput({ discountCents: 60000 })), 403);
  let notes = await complianceNotifications(f.env, AGENT, '');
  assert.ok(notes.some(n => n.title === 'Warning 2 of 3'));
  assert.equal((await teamCompliance(f.env, MANAGER)).escalations.length, 0);
  // A pipeline pre-check warning counts too.
  f.ops.prepare("INSERT INTO ops_stage_prechecks(id,request_id,module,record_id,actor_id,actor_role,team,action,from_stage,to_stage,outcome,applied,acknowledged,findings_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(rid(), rid(), 'leads', 'L-1', AGENT.id, 'sales', 'sales', 'set_stage', 'new', 'contacted', 'warning', 1, 1, JSON.stringify([{ code: 'vin_missing' }]), new Date().toISOString());
  const strikes = await strikesFor(f.env, AGENT.id);
  assert.equal(strikes.length, 3); assert.equal(strikes[2].escalated, true);
  const team = await teamCompliance(f.env, MANAGER);
  assert.equal(team.escalations[0].userId, AGENT.id);
  notes = await complianceNotifications(f.env, ADMIN, '');
  assert.ok(notes.some(n => /has 3 rule warnings/.test(n.title)));
  await rejects(teamCompliance(f.env, AGENT), 403, 'COMPLIANCE_FORBIDDEN');
});

test('a phone charge needs the customer approval and a matched ID first, then opens the secure page', async t => {
  const gw = fakeGateway();
  const f = fixture(t, GATEWAY);
  const { quote } = await createQuote(f.env, AGENT, quoteInput());
  const { invoiceId } = await convertQuote(f.env, AGENT, quote.id, { requestId: rid() });
  // Agents cannot charge at all.
  await rejects(startPhoneCharge(f.env, AGENT, invoiceId, { origin: ORIGIN }, gw.fetcher), 403, 'BILLING_FORBIDDEN');
  // Finance (here a manager) is refused before approval, and it is counted.
  await rejects(startPhoneCharge(f.env, MANAGER, invoiceId, { origin: ORIGIN }, gw.fetcher), 409, 'BILLING_NOT_APPROVED');
  assert.equal((await myCompliance(f.env, MANAGER)).warnings[0].code, 'charge_before_approval');
  // The customer approves on their invoice page.
  const sent = await sendBrandedInvoice(f.env, AGENT, invoiceId, { requestId: rid() }, { origin: ORIGIN });
  const token = sent.link.split('/i/')[1];
  let html = await (await page(f.env, '/i/' + token)).text();
  assert.match(html, /Approve this charge/); assert.match(html, /never ask for card numbers/);
  html = await (await page(f.env, `/i/${token}/approve`, { method: 'POST', form: { name: 'Sample Customer', agree: 'yes' } })).text();
  assert.match(html, /Your approval is saved/);
  let inv = await getBillingInvoice(f.env, MANAGER, invoiceId);
  assert.equal(inv.billing.approvalStatus, 'approved'); assert.equal(inv.billing.approvedCents, 170000); assert.equal(inv.readyToCharge, false);
  // ID check: the name must match the approver; no ID numbers.
  await rejects(recordIdCheck(f.env, MANAGER, invoiceId, { result: 'matched', method: 'video_call', idType: 'drivers_license', nameOnId: 'D1234567' }), 400, 'BILLING_SENSITIVE_NUMBER');
  await rejects(recordIdCheck(f.env, MANAGER, invoiceId, { result: 'matched', method: 'video_call', idType: 'drivers_license', nameOnId: 'Someone Else' }), 409, 'BILLING_NAME_MISMATCH');
  await rejects(recordIdCheck(f.env, AGENT, invoiceId, { result: 'matched', method: 'video_call', idType: 'drivers_license', nameOnId: 'Sample Customer' }), 403);
  inv = await recordIdCheck(f.env, MANAGER, invoiceId, { result: 'matched', method: 'video_call', idType: 'drivers_license', nameOnId: 'SAMPLE A CUSTOMER' });
  assert.equal(inv.readyToCharge, true);
  const charge = await startPhoneCharge(f.env, MANAGER, invoiceId, { origin: ORIGIN }, gw.fetcher);
  assert.equal(charge.pageUrl, 'https://test.authorize.net/payment/payment'); assert.equal(charge.token, 'fixture-page-token');
  const req = gw.calls[0].body.getHostedPaymentPageRequest;
  assert.equal(req.transactionRequest.amount, '1700.00'); assert.equal(req.transactionRequest.order.invoiceNumber, inv.invoice.number);
  assert.equal(JSON.stringify(req).includes('cardNumber'), false);
});

test('a confirmed gateway transaction records the payment once and flags a name that does not match the ID', async t => {
  const f = fixture(t, GATEWAY);
  const { quote } = await createQuote(f.env, AGENT, quoteInput());
  const { invoiceId } = await convertQuote(f.env, AGENT, quote.id, { requestId: rid() });
  const number = f.ops.prepare('SELECT number FROM ops_invoices WHERE id=?').get(invoiceId).number;
  f.ops.prepare("UPDATE ops_invoice_billing SET approval_status='approved',approved_name='Sample Customer',approved_cents=170000,id_status='matched',id_name_on_card='Sample Customer' WHERE invoice_id=?").run(invoiceId);
  f.ops.prepare("INSERT INTO ops_gateway_sessions(id,invoice_id,channel,amount_cents,started_by,started_by_name,created_at) VALUES(?,?,?,?,?,?,?)").run(rid(), invoiceId, 'phone', 170000, MANAGER.id, MANAGER.name, new Date().toISOString());
  const raw = { transId: '60123456789', transactionStatus: 'capturedPendingSettlement', responseCode: 1, authAmount: 1700, settleAmount: 1700, order: { invoiceNumber: number },
    billTo: { firstName: 'Different', lastName: 'Person' }, payment: { creditCard: { cardNumber: 'XXXX1111', cardType: 'Visa' } } };
  const tx = normalizeTransaction(raw);
  assert.deepEqual([tx.cardLast4, tx.amountCents, tx.approved], ['1111', 170000, true]);
  assert.equal((await recordGatewayTransaction(f.env, tx)).payment, true);
  assert.equal((await recordGatewayTransaction(f.env, tx)).created, false, 'the same transaction is never recorded twice');
  const invoice = f.ops.prepare('SELECT status,paid_cents FROM ops_invoices WHERE id=?').get(invoiceId);
  assert.deepEqual({ ...invoice }, { status: 'paid', paid_cents: 170000 });
  const payment = f.ops.prepare('SELECT method,reference FROM ops_invoice_payments').get();
  assert.deepEqual({ ...payment }, { method: 'card_terminal', reference: '60123456789' });
  const alerts = (await teamCompliance(f.env, ADMIN)).alerts;
  assert.ok(alerts.some(a => a.code === 'card_name_mismatch' && a.actorId === MANAGER.id));
  assert.equal(namesMatch('John A. Smith', 'JOHN SMITH'), true); assert.equal(namesMatch('John Smith', 'Jane Doe'), false);
});

test('the webhook is accepted only with a valid Authorize.Net signature', async t => {
  const f = fixture(t, GATEWAY);
  const body = JSON.stringify({ eventType: 'net.authorize.payment.authcapture.created', payload: { id: '601', entityName: 'transaction' } });
  const sig = 'sha512=' + createHmac('sha512', GATEWAY.AUTHNET_SIGNATURE_KEY).update(body).digest('hex').toUpperCase();
  assert.equal(await verifyWebhookSignature(f.env, body, sig), true);
  assert.equal(await verifyWebhookSignature(f.env, body + ' ', sig), false);
  assert.equal(await verifyWebhookSignature({}, body, sig), false);
  assert.equal(webhookTransactionId(JSON.parse(body)), '601');
  assert.equal(webhookTransactionId({ eventType: 'net.authorize.customer.created', payload: { id: '1' } }), '');
  const res = await handleGatewayWebhook(new Request(ORIGIN + '/webhooks/authorize-net', { method: 'POST', body, headers: { 'x-anet-signature': 'sha512=' + '0'.repeat(128) } }), f.env);
  assert.equal(res.status, 403);
});

test('payment details need a second manager or administrator to approve them', async t => {
  const f = fixture(t);
  await rejects(proposeSetting(f.env, AGENT, { requestId: rid(), key: 'wire', value: { enabled: true } }), 403);
  assert.throws(() => validateSetting('bank_transfer', { enabled: true, bankName: 'Sample Bank', accountName: 'AUAPW LLC', routingNumber: '12', accountNumber: '1234' }), /9 digits/);
  assert.throws(() => validateSetting('pay_later', { enabled: true, providers: [{ name: 'Sample', url: 'http://example.invalid' }] }), /https/);
  const { id } = await proposeSetting(f.env, MANAGER, { requestId: rid(), key: 'zelle', value: { enabled: true, handle: 'pay@example.invalid', recipientName: 'AUAPW LLC' } });
  await rejects(decideSetting(f.env, MANAGER, id, { decision: 'approve' }), 403, 'BILLING_SAME_PERSON');
  assert.ok((await teamCompliance(f.env, ADMIN)).alerts.some(a => a.code === 'payment_details_change'));
  await decideSetting(f.env, ADMIN, id, { decision: 'approve' });
  const settings = await listSettings(f.env, ADMIN);
  assert.equal(settings.settings.zelle.handle, 'pay@example.invalid'); assert.equal(settings.pending.length, 0);
});

test('the customer invoice page shows only offered, enabled methods and the pay-later link', async t => {
  const f = fixture(t);
  const { id } = await proposeSetting(f.env, MANAGER, { requestId: rid(), key: 'zelle', value: { enabled: true, handle: 'pay@example.invalid', recipientName: 'AUAPW LLC' } });
  await decideSetting(f.env, ADMIN, id, { decision: 'approve' });
  const { quote } = await createQuote(f.env, AGENT, quoteInput());
  const { invoiceId } = await convertQuote(f.env, AGENT, quote.id, { requestId: rid(), options: ['zelle', 'wire', 'pay_later'] });
  await saveInvoiceOptions(f.env, AGENT, invoiceId, { options: ['zelle', 'wire', 'pay_later'], payLaterUrl: 'https://paylater.example.invalid/apply', emiUrl: '' });
  await rejects(saveInvoiceOptions(f.env, AGENT, invoiceId, { options: ['zelle'], payLaterUrl: 'javascript:alert(1)', emiUrl: '' }), 400);
  const { link } = await sendBrandedInvoice(f.env, AGENT, invoiceId, { requestId: rid() }, { origin: ORIGIN });
  const html = await (await page(f.env, '/i/' + link.split('/i/')[1])).text();
  assert.match(html, /pay@example\.invalid/); assert.match(html, /paylater\.example\.invalid\/apply/);
  assert.doesNotMatch(html, /Wire transfer/, 'wire is offered but not set up, so it is hidden');
  assert.doesNotMatch(html, /Pay .* by card/, 'card online was not offered');
  assert.equal((await page(f.env, '/i/' + 'a'.repeat(64))).status, 404);
  const logo = await page(f.env, '/brand/logo.jpg');
  assert.equal(logo.headers.get('content-type'), 'image/jpeg'); assert.ok((await logo.arrayBuffer()).byteLength > 1000);
});

test('branded email escapes customer text and never asks for card numbers', () => {
  const html = documentEmailHtml('invoice', { number: 'INV-1', customerName: '<script>x</script>', items: [{ description: 'Part <b>', quantity: 1, unitCents: 100 }], subtotalCents: 100, totalCents: 100 },
    { logoUrl: ORIGIN + '/brand/logo.jpg', link: ORIGIN + '/i/abc', contact: {}, intro: 'Hello <you>' });
  assert.doesNotMatch(html, /<script>/); assert.match(html, /&lt;b&gt;/); assert.match(html, /never ask for card numbers/);
});

test('bank statements import with masked numbers, match automatically, and feed the daily totals', async t => {
  const f = fixture(t);
  assert.deepEqual(parseCsv('a,"b,c",d\n1,"say ""hi""",3\n'), [['a', 'b,c', 'd'], ['1', 'say "hi"', '3']]);
  assert.equal(maskDigits('ACH CREDIT ACCT 123456789012 REF'), 'ACH CREDIT ACCT ••9012 REF');
  assert.ok(detectColumns(['Posting Date', 'Description', 'Debit', 'Credit']));
  const { quote } = await createQuote(f.env, AGENT, quoteInput());
  const { invoiceId } = await convertQuote(f.env, AGENT, quote.id, { requestId: rid() });
  const today = new Date().toISOString().slice(0, 10), [y, m, d] = today.split('-');
  f.ops.prepare("INSERT INTO ops_invoice_payments(id,request_id,invoice_id,method,amount_cents,reference,received_at,recorded_by,created_at) VALUES(?,?,?,?,?,?,?,?,?)").run(rid(), rid(), invoiceId, 'zelle', 170000, 'ZL-1', today, MANAGER.id, new Date().toISOString());
  f.ops.prepare("UPDATE ops_invoices SET paid_cents=170000,status='paid' WHERE id=?").run(invoiceId);
  const csv = `Date,Description,Amount\n${m}/${d}/${y},ZELLE FROM SAMPLE CUSTOMER 998877665544,"1,700.00"\n${m}/${d}/${y},FEDEX FREIGHT,-125.50\n`;
  await rejects(importBankStatement(f.env, AGENT, { requestId: rid(), accountLabel: 'Checking', csv }), 403, 'BOOKS_FORBIDDEN');
  const result = await importBankStatement(f.env, MANAGER, { requestId: rid(), accountLabel: 'Business checking', fileName: 'stmt.csv', csv });
  assert.deepEqual([result.added, result.skipped, result.matched], [2, 0, 1]);
  const again = await importBankStatement(f.env, MANAGER, { requestId: rid(), accountLabel: 'Business checking', fileName: 'stmt.csv', csv });
  assert.equal(again.added, 0, 'the same statement is not imported twice');
  const lines = (await listBankLines(f.env, MANAGER, new URLSearchParams())).rows;
  assert.ok(lines.every(l => !l.description.includes('998877665544')));
  const out = lines.find(l => l.amountCents < 0);
  assert.equal(out.category, 'shipping');
  await updateBankLine(f.env, MANAGER, out.id, { action: 'category', category: 'yard_purchase' });
  const daily = await dailyBooks(f.env, MANAGER, new URLSearchParams());
  assert.equal(daily.totals.salesCents, 170000); assert.equal(daily.totals.crmInCents, 170000); assert.equal(daily.totals.bankInCents, 170000); assert.equal(daily.totals.bankOutCents, 12550); assert.equal(daily.totals.unmatchedCredits, 0);
});

test('the portal packages the billing screens and lets a phone charge post only to Authorize.Net', async () => {
  const { UI_HTML } = await import('../src/ui.js');
  assert.match(UI_HTML, /Quotes &amp; invoices|Quotes & invoices/); assert.match(UI_HTML, /function renderBooks/); assert.match(UI_HTML, /Rules & alerts/);
  const worker = readFileSync(new URL('../src/worker.js', import.meta.url), 'utf8');
  assert.match(worker, /form-action 'self' \$\{GATEWAY_PAGE_ORIGINS\.join\(' '\)\}/);
  const { GATEWAY_PAGE_ORIGINS } = await import('../src/payment-gateways.js');
  assert.deepEqual([...GATEWAY_PAGE_ORIGINS], ['https://accept.authorize.net', 'https://test.authorize.net']);
});
