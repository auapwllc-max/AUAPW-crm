-- Owner alerts (Phase 3): owner away reports sent by JustCall SMS, the 3-warning
-- escalation for team managers and per-agent end-of-shift summaries. OPS only.
-- Additive migration: it creates new tables and changes no existing table. Apply
-- after schema.sql, oversight-schema.sql and pipeline-schema.sql.
--
-- Nothing here stores a message body, a phone number, a secret or customer data:
-- send attempts keep a status and counts only, escalations keep the staff member
-- and the number of warnings, and shift reports keep action counts.
-- The owner's away/available switch and the "Owner alerts" switch live in the
-- existing settings table (key 'ownerAlerts'); the last cron run is kept under
-- key 'ownerAlertsCron'.

CREATE TABLE IF NOT EXISTS ops_owner_alert_sends (
 id TEXT PRIMARY KEY,
 kind TEXT NOT NULL CHECK(kind IN ('report','escalation','test')),
 channel TEXT NOT NULL DEFAULT 'sms' CHECK(channel IN ('sms','call')),
 status TEXT NOT NULL CHECK(status IN ('sent','failed','skipped')),
 http_status INTEGER CHECK(http_status IS NULL OR http_status BETWEEN 100 AND 599),
 reason TEXT NOT NULL DEFAULT '' CHECK(length(reason)<=60),
 escalation_id TEXT NOT NULL DEFAULT '' CHECK(length(escalation_id)<=80),
 report_from TEXT NOT NULL DEFAULT '',
 report_to TEXT NOT NULL DEFAULT '',
 chars INTEGER NOT NULL DEFAULT 0 CHECK(chars BETWEEN 0 AND 1600),
 actor_id TEXT NOT NULL DEFAULT '' CHECK(length(actor_id)<=200),
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_owner_alert_sends_by_time ON ops_owner_alert_sends(created_at);
CREATE INDEX IF NOT EXISTS ops_owner_alert_sends_by_kind ON ops_owner_alert_sends(kind,status,created_at);

-- One row per escalation: the same staff member had 3 or more distinct pipeline
-- pre-check warnings or blocks in a rolling 24 hours. At most one per agent per
-- window. Team managers of `team` and administrators see it as an alert.
CREATE TABLE IF NOT EXISTS ops_owner_escalations (
 id TEXT PRIMARY KEY,
 agent_id TEXT NOT NULL CHECK(length(agent_id) BETWEEN 1 AND 200),
 agent_name TEXT NOT NULL DEFAULT '' CHECK(length(agent_name)<=200),
 team TEXT NOT NULL DEFAULT '' CHECK(team IN ('','sales','support','buying','shipping')),
 kind TEXT NOT NULL DEFAULT 'precheck_warnings' CHECK(kind IN ('precheck_warnings')),
 event_count INTEGER NOT NULL CHECK(event_count BETWEEN 1 AND 100000),
 window_start TEXT NOT NULL,
 window_hours INTEGER NOT NULL DEFAULT 24 CHECK(window_hours BETWEEN 1 AND 168),
 owner_notified INTEGER NOT NULL DEFAULT 0 CHECK(owner_notified IN (0,1)),
 notified_at TEXT,
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_owner_escalations_by_agent ON ops_owner_escalations(agent_id,created_at);
CREATE INDEX IF NOT EXISTS ops_owner_escalations_by_time ON ops_owner_escalations(created_at);
CREATE INDEX IF NOT EXISTS ops_owner_escalations_pending ON ops_owner_escalations(owner_notified,created_at);

-- One summary per staff member and business day (Asia/Kolkata). Written at
-- sign-out and completed by the scheduled end-of-day run. Counts only.
CREATE TABLE IF NOT EXISTS ops_shift_reports (
 user_id TEXT NOT NULL CHECK(length(user_id) BETWEEN 1 AND 200),
 day TEXT NOT NULL CHECK(day GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
 user_name TEXT NOT NULL DEFAULT '' CHECK(length(user_name)<=200),
 user_role TEXT NOT NULL DEFAULT '' CHECK(length(user_role)<=20),
 source TEXT NOT NULL CHECK(source IN ('sign_out','end_of_day')),
 counts_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(counts_json)),
 first_activity_at TEXT,
 last_activity_at TEXT,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 PRIMARY KEY(user_id,day)
);
CREATE INDEX IF NOT EXISTS ops_shift_reports_by_day ON ops_shift_reports(day,user_id);
