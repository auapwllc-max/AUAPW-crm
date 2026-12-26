# Quotes, invoices, payments and rule alerts

## What it adds

- **Quotes & invoices** (every team member): branded quotes with the AUAPW logo, sent by email with a customer link to
  accept. A quote turns into a finance-desk invoice. The branded invoice email opens the customer's own page with
  every payment option the agent offered: card online (Authorize.Net), card over the phone, Zelle, bank transfer,
  wire, check, pay later and EMI links.
- **Phone card charges** (finance, managers, admins): the customer approves the exact amount on their invoice page
  (typed name and tick box, saved with time, IP and browser). Finance checks a government photo ID on a video call or
  in person and records only who checked it, how, the kind of ID and the name. The **Charge card** button unlocks
  only then and opens Authorize.Net's secure page in a new tab. The card is typed there, never in the CRM.
- **Finance books** (finance, managers, admins): daily sales, money in (CRM) and money in/out (bank); bank statement
  CSV import with automatic and manual matching; customer payment details that change only after a second approval;
  a banking safety guide.
- **Rules & alerts**: every rule break is a warning for the agent ("Warning 1 of 3"). From the third warning in 30
  days (pipeline pre-check warnings included), managers and administrators are told in the notifications bell.
  Suspicious activity goes to them at once: ID not matching the cardholder, card name not matching the ID, three or
  more declined cards on one invoice, a card payment recorded by hand with no gateway record, three or more voids in a
  week, and any request to change payment details. `complianceDigest()` in `src/compliance.js` gives counts by agent
  for the daily AI report.

## Never stored

Card numbers, security codes, customer bank numbers, ID numbers or ID images. Card numbers typed into a quote are
refused (and counted as a warning). Bank statement descriptions are saved with long digit runs masked.

## Set up

1. Apply `billing-schema.sql` to the operations database (after `finance-schema.sql` and `pipeline-schema.sql`).
2. Add worker secrets from Authorize.Net (Account > Settings > API Credentials & Keys):
   `AUTHNET_API_LOGIN_ID`, `AUTHNET_TRANSACTION_KEY`, `AUTHNET_SIGNATURE_KEY`. Optional `AUTHNET_MODE=sandbox` for
   testing.
3. In Authorize.Net, add a webhook for payment events to `https://<portal host>/webhooks/authorize-net`. Without it,
   use **Check card payment** on each invoice.
4. Optional worker variables printed on documents: `BRAND_PHONE`, `BRAND_EMAIL`, `BRAND_ADDRESS`.
5. Managers or administrators enter Zelle, bank, wire, check, pay-later and EMI details on Finance books > Payment
   details; a second manager or administrator approves each change.
