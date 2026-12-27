# AI backup for agents

When an agent is away, an AI answers the customers who text, call or email that agent, the way a live agent would,
and lists every conversation on the **AI backup** page for the agent to follow up.

Everything is off until an admin turns on the company switch and sets an agent's cover.

## What it does

| Customer does | What happens when the agent is covered | Needs |
| --- | --- | --- |
| Texts the agent's JustCall number | The AI replies from the same number, following the sales workflow (vehicle, part, ZIP), answering only from published AUAPW guidance | JustCall API key and secret, JustCall webhook, Workers AI |
| Calls and the call is missed | A text back: "Hi, this is Maya's AI assistant at AUAPW. Sorry we missed your call…" | JustCall API key and secret, JustCall webhook |
| Emails the agent's Gmail | The AI replies in the same Gmail thread, signed as Maya's AI assistant | Google sign-in keys, the agent connects Gmail on the Calls & email page, Workers AI |
| Calls and wants the phone answered | JustCall's AI Voice Agent answers. Its "before call" action asks this CRM who is calling | JustCall's paid AI Voice Agent add-on, `AGENT_VOICE_TOKEN` |

"Away" means the agent is not marked available for work, or has not been signed in to the CRM for a few minutes.
Cover can also be "Always". A missed call is texted back whenever cover is on.

## Safety rules (enforced in code)

- Says it is an AI assistant in its first text to a customer, whenever a customer asks, and in every email.
- Never asks for, repeats or accepts card numbers, bank details or ID numbers, and never takes a payment.
  A customer who sends one gets a fixed safe reply and is handed to the agent.
- Never gives prices, discounts, stock or delivery promises. An AI reply that does is replaced by a safe one.
- No outside links, phone numbers or email addresses, and no competitor names.
- Hands the customer to the agent when they ask for a person, a refund, a manager or mention a dispute, and after
  4 AI replies per customer per day (adjustable). A company cap of 150 AI replies a day (adjustable).
- Customers who text STOP are never texted again.
- Never answers company, automatic or newsletter mail, and only answers emails that arrive after cover started
  (at most 3 hours back), so turning it on never replies to an old inbox.
- Stored: the AI's own replies, the customer's last four digits and a one-way hash. Not stored: what the customer wrote.

## Setup

1. Apply `agent-backup-schema.sql` to the OPS database (after `comms-schema.sql`, `crm-schema.sql`, `routing-schema.sql`).
2. Secrets: `JUSTCALL_API_KEY`, `JUSTCALL_API_SECRET` (already used by Calls & email). For email: `GOOGLE_CLIENT_ID`,
   `GOOGLE_CLIENT_SECRET`. Optional: `AGENT_BACKUP_SALT` (16+ characters) for the contact hash,
   `AGENT_BACKUP_SKIP_DOMAINS` (comma list of extra company domains), `AGENT_VOICE_TOKEN` (32+ characters) for phone answering.
3. In JustCall: Settings, APIs and Webhooks. Add the webhook address shown on the AI backup page
   (`https://<crm>/webhooks/justcall/agent-backup`) for **SMS received**, **Missed call** and **Voicemail**
   (and **AI Voice Agent data** if you use phone answering). The CRM checks JustCall's signature on every event.
4. On the AI backup page, for each agent: check their JustCall number, choose cover ("When away" or "Always").
5. Use **Try it** to see what the AI would say. Nothing is sent from Try it.
6. Turn on the company switch.

### Phone answering (optional, paid JustCall add-on)

JustCall's API cannot answer a call. JustCall's AI Voice Agent can, as a paid add-on set up by JustCall's sales team.
For each covered agent, create an AI Voice Agent on the agent's number, routed for unanswered or after-hours calls,
and add a "before call" custom action:

- GET the "Phone answering link" shown for that agent on the AI backup page
  (`/voice/agent-backup?agent=<key>&phone={{CallerNumber}}`)
- Header `Authorization: Bearer <AGENT_VOICE_TOKEN>`
- Map `greeting`, `agentFirstName`, `customer.firstName`, `customer.vehicle`, `customer.part`, `customer.orderStatus` and `rules`.

The lookup returns only the caller's first name, vehicle, part and a plain-word status. No addresses, amounts, VINs or tracking numbers.
