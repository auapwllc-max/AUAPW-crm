-- Admin Popat owner report: the daily report to the owner and the phone report log. OPS only.
-- Additive migration: it creates new tables and changes no existing table. Apply after
-- schema.sql and owner-alerts-schema.sql. Safe to re-apply.
--
-- A report keeps counts, money totals and staff first names only. No customer names, contact
-- details, VINs, tracking numbers, phone numbers or secrets are stored. The settings (on/off and
-- the hour, India time) live in the settings table under key 'ownerDaily'; the CRM changes
-- already reported are kept under key 'ownerReleaseNotesSeen'.

CREATE TABLE IF NOT EXISTS ops_owner_daily_reports (
 day TEXT PRIMARY KEY CHECK(day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
 status TEXT NOT NULL CHECK(status IN ('building','ready')),
 report_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(report_json)),
 summary TEXT NOT NULL DEFAULT '' CHECK(length(summary)<=2000),
 written_by TEXT NOT NULL DEFAULT '' CHECK(length(written_by)<=60),
 sms_status TEXT NOT NULL DEFAULT 'pending' CHECK(sms_status IN ('pending','sent','failed','skipped')),
 sms_reason TEXT NOT NULL DEFAULT '' CHECK(length(sms_reason)<=60),
 email_status TEXT NOT NULL DEFAULT 'pending' CHECK(email_status IN ('pending','sent','failed','skipped')),
 email_reason TEXT NOT NULL DEFAULT '' CHECK(length(email_reason)<=60),
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
);

-- Every text or email of a daily report: status only, never the message or the number.
CREATE TABLE IF NOT EXISTS ops_owner_daily_sends (
 id TEXT PRIMARY KEY,
 day TEXT NOT NULL,
 channel TEXT NOT NULL CHECK(channel IN ('sms','email')),
 kind TEXT NOT NULL CHECK(kind IN ('scheduled','manual')),
 status TEXT NOT NULL CHECK(status IN ('sent','failed','skipped')),
 reason TEXT NOT NULL DEFAULT '' CHECK(length(reason)<=60),
 actor_id TEXT NOT NULL DEFAULT '' CHECK(length(actor_id)<=200),
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_owner_daily_sends_by_time ON ops_owner_daily_sends(created_at);

-- Every call to the phone report endpoint: outcome only, never the caller number or the PIN.
CREATE TABLE IF NOT EXISTS ops_owner_voice_requests (
 id TEXT PRIMARY KEY,
 outcome TEXT NOT NULL CHECK(outcome IN ('answered','refused','limited')),
 reason TEXT NOT NULL DEFAULT '' CHECK(reason IN ('','token','caller','pin','limit')),
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_owner_voice_requests_by_time ON ops_owner_voice_requests(outcome,created_at);
