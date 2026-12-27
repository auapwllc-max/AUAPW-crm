# Admin portal setup

How to set up the AUAPW admin portal (`/admin`) of the Next.js application.
The separate Cloudflare operations Worker has its own guide in
[`tools/auapw-operations-worker/README.md`](tools/auapw-operations-worker/README.md).

## 1. Configure settings

Set these in your hosting provider's environment settings for production, or in a
local `.env.local` for development (it is git-ignored). `.env.example` lists every
setting with comments.

| Setting | Needed for |
| --- | --- |
| `DATABASE_URL` | **Required.** The storefront PostgreSQL database. |
| `BETTER_AUTH_SECRET` | **Required.** Signs admin, staff and customer sessions. At least 32 random characters: `openssl rand -base64 32`. `ADMIN_SESSION_SECRET` is accepted instead. |
| `ADMIN_PASSWORD` | **Required for the first sign-in.** Once you change the owner password in **Admin > Security**, the saved password is used and this becomes a fallback only. |
| `ADMIN_EMAIL` | Owner sign-in email. Defaults to `Info@Allusedautopartswarehouse.com`; `info@auapw.com` is also accepted. |
| `AUAPW_PUBLIC_URL` | Staff invitation links and the GitHub sign-in callback. Your `https://` site address. |
| `RESEND_API_KEY` and `EMAIL_FROM` (or `RESEND_EMAIL_DOMAIN`) | Order, quote, staff-invitation and password-reset email. The sender domain must be verified in Resend. |
| `ADMIN_RESET_SECRET` | "Forgot password" codes for the owner account. Use its own random value. |
| `CRON_SECRET` | Scheduled jobs (daily report, CRM, fulfillment, marketing). Cron routes reject every request while it is unset. |
| `BLOB_READ_WRITE_TOKEN` | Catalog spreadsheet uploads. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_ADMIN_ALLOWED_IDS` | Optional **Continue with GitHub** button. Set all three. The allow list holds numeric GitHub account IDs, not usernames (find yours at `https://api.github.com/users/<username>`). The OAuth app's callback URL is `<AUAPW_PUBLIC_URL>/api/portal/auth/github/callback`. |
| `AI_GATEWAY_API_KEY` | Optional admin AI assistant, through Vercel AI Gateway. |

Never commit real values. Change a setting in your hosting provider, then redeploy.

## 2. Create the admin storage

The admin portal keeps its data (team directory, CRM, chats, fulfillment and so on)
in tables next to the storefront's `orders` and `leads` tables. One command checks
everything and creates what is missing:

```sh
pnpm install
npm run setup:admin              # check only: writes nothing
npm run setup:admin -- --apply   # create the missing admin tables and columns
```

The command reads settings from the environment, then `.env.local`, then `.env`.
It prints setting names only, never their values, and shows which database host it
is about to change.

- **Check only** reports each setting, confirms the database connection, and lists
  which of the 18 storage migrations look applied. It exits with an error while a
  required setting is missing.
- **`--apply`** runs every `scripts/migrate-*.mjs` in dependency order, then checks
  the result. Every migration is safe to re-run. If one fails, fix the cause and run
  the command again. It never creates accounts, sets passwords, or copies or
  deletes orders, leads or customers. It does add the default payment methods
  (Authorize.Net and Pay by Phone switched on, others off) when that list is empty.
- If it reports **Missing storefront tables**, `DATABASE_URL` points at a database
  without the storefront's `orders` and `leads` tables. Point it at the production
  database, or a restored copy, rather than an empty one.

Run it against a copy of the production database first if you can. To run a single
migration, use its own npm script, for example `npm run migrate:crm`.

## 3. Sign in

1. Open `/admin/login` on your site (`https://admin.allusedautopartswarehouse.com`
   also leads there), or `http://localhost:3000/admin/login` after `npm run dev`.
2. Sign in with `ADMIN_EMAIL` and `ADMIN_PASSWORD`, or with **Continue with GitHub**
   if configured.
3. Open **Admin > Settings & Health** (`/admin/settings`). It checks every setting
   and every table and column the admin reads, and names anything missing.
4. Open **Admin > Security** (`/admin/security`) and set a new owner password. It is
   stored hashed in the database and signs out older sessions.

Owner sessions last 8 hours in an HTTP-only cookie.

## 4. Add your team

Add staff in **Admin > Team** (`/admin/team`). Each person gets a team (sales,
support, buying, finance or developer) and an access level:

- **Limited**: only the workspace for their team.
- **All**: the full admin workspace.

Invitations are emailed and are accepted at `/staff/accept-invite`, so they need
`RESEND_API_KEY`, a verified sender and `AUAPW_PUBLIC_URL`. Staff sign in on the
same `/admin/login` page as the owner.

## Troubleshooting

| Message | Fix |
| --- | --- |
| "Admin login is not configured on this server" | Set `ADMIN_PASSWORD` and `BETTER_AUTH_SECRET`, then redeploy. |
| "Invalid email or password" | Use `ADMIN_EMAIL` (or the default address above). If the password was changed in Admin > Security, `ADMIN_PASSWORD` no longer applies; use **Forgot password**. |
| "Password reset email is not configured" | Set `ADMIN_RESET_SECRET`, `RESEND_API_KEY` and `EMAIL_FROM`. |
| "GitHub sign-in is not configured" | Set all three GitHub settings and `AUAPW_PUBLIC_URL`. |
| "This GitHub account is not authorized" | Add the account's numeric ID to `GITHUB_ADMIN_ALLOWED_IDS`. |
| An admin page is empty or shows a missing table | Run `npm run setup:admin` and follow what it reports. |
