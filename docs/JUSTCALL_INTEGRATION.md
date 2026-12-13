# JustCall call and SMS integration

Adds live webhook intake, call and text history, SMS sending and contact push to the existing read-only call index in [COMMUNICATIONS.md](./COMMUNICATIONS.md).

## Setup
1. `pnpm migrate:justcall` (creates `justcall_webhook_events`, `justcall_calls`, `justcall_messages`; no CRM record is changed).
2. Keep `JUSTCALL_API_KEY` and `JUSTCALL_API_SECRET` set. The API secret also verifies webhook signatures.
3. In JustCall, open APIs and Webhooks, then Webhook Settings, and subscribe `https://www.auapw.com/api/webhooks/justcall` to the call events (`call.incoming`, `call.answered`, `call.missed`, `call.voicemail`, `call.completed`, `call.updated`, `jc.call_ai_generated`) and SMS events (`sms.sent`, `sms.received`, `sms.status_updated`). Optionally set `JUSTCALL_WEBHOOK_URL` to that exact URL.

## Behavior
- `POST /api/webhooks/justcall` verifies `HMAC-SHA256(secret, "{secret}|{urlencode(webhook_url)}|{type}|{timestamp}")` in constant time, de-duplicates on `request_id` inside one transaction with the data write, and returns 503 on storage failure so JustCall retries. A finished call is never moved back to ringing by a late event.
- `GET /api/admin/justcall?phone=` returns calls and texts for a number (matched on the last ten digits). `?view=live` returns ringing and in-progress calls and today's per-agent totals. Administrator session required.
- `POST /api/admin/justcall` with `action: send_sms` or `sync_contact` (same-origin JSON, administrator session). Provider error text is not returned to the browser.
- AI summary, sentiment and score are stored from `jc.call_ai_generated`; transcripts are stored but not returned in lists.

## Not available through the JustCall API
- Click-to-call for ordinary calls: use a `tel:` link or JustCall's Dialer SDK. The API only starts outbound AI-voice-agent calls.
- Listening in or whispering on a live call. The live board shows who is on a call.

Tests: `node --test scripts/justcall.test.cjs` (mocked; no real JustCall account call is made).

## Screens
- CRM contact detail shows a "Calls and texts (JustCall)" panel for contacts with a phone number: call and text history with AI summaries, a Call (`tel:`) button, and a send-text box.
- `/admin/live-calls` shows calls ringing or in progress and today's per-agent totals, refreshing every 15 seconds while visible.

## AI alert line and staff email

- **AI alerts** (`/api/cron/justcall-alerts`, daily in `vercel.json`): texts the owner from the AI line about missed calls, voicemails and texts with no reply after 15 minutes. Off unless `JUSTCALL_AI_LINE` and `JUSTCALL_ALERT_TO` are set (+15551234567 format; ALERT_TO may list up to 5 comma-separated numbers). Each event is alerted once. Hourly or faster checks need a Vercel plan that allows it; change the schedule in `vercel.json`.
- **Staff email**: send and history box on a contact that has an email, sent through Resend (`RESEND_API_KEY`), replies go to the staff member's address. Inbox reading (Gmail) is not built.
- Run `pnpm migrate:justcall` again to add the `justcall_alerts_sent` and `crm_staff_emails` tables.
- **Sales Dialer** (`/staff/dialer`, sales agents only): each agent sees only customers assigned to them (same assignment scope as the sales portal), with call, text and email history. Texts go out from `JUSTCALL_DIALER_LINE`; agents cannot choose another line. Calls use the phone's `tel:` link.
- **Admin monitoring** is the Live calls page; **routing** is the existing Availability & assignment page. JustCall's own phone-system routing is set in JustCall, not through its API.

## Account analytics

The admin **Live calls** page also shows JustCall account analytics (`GET /v2.1/calls/analytics/account`): total, incoming and outgoing calls, answer and connect rates, missed and voicemail counts, the 30-second SLA rate, and average talk, ring, queue and handle times. It uses the same `JUSTCALL_API_KEY` and `JUSTCALL_API_SECRET`. The CRM asks for one month at most per request, which is JustCall's limit for a single range, and JustCall refreshes the figures about every 15 minutes. Only the admin session can read it (`/api/admin/justcall?view=analytics&from=YYYY-MM-DD&to=YYYY-MM-DD`).
