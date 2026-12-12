-- Team oversight: team membership, manager scope and company work rules. OPS only.
-- Additive migration. Apply to the existing OPS database before releasing this build.
CREATE TABLE IF NOT EXISTS ops_team_config (
 id INTEGER PRIMARY KEY CHECK(id=1),
 revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
 last_request_id TEXT NOT NULL DEFAULT '',
 updated_by TEXT NOT NULL DEFAULT '',
 updated_at TEXT NOT NULL
);
INSERT OR IGNORE INTO ops_team_config(id,updated_at) VALUES(1,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
CREATE TABLE IF NOT EXISTS ops_team_members (
 user_id TEXT NOT NULL CHECK(length(user_id) BETWEEN 1 AND 200),
 team TEXT NOT NULL CHECK(team IN ('sales','support','buying','shipping')),
 is_manager INTEGER NOT NULL DEFAULT 0 CHECK(is_manager IN (0,1)),
 updated_by TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 PRIMARY KEY(user_id,team)
);
CREATE INDEX IF NOT EXISTS ops_team_members_by_team ON ops_team_members(team,is_manager);
CREATE TABLE IF NOT EXISTS ops_work_rules (
 id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 80),
 title TEXT NOT NULL CHECK(length(title) BETWEEN 3 AND 120),
 description TEXT NOT NULL CHECK(length(description) BETWEEN 3 AND 1000),
 team TEXT NOT NULL CHECK(team IN ('all','sales','support','buying','shipping')),
 severity TEXT NOT NULL CHECK(severity IN ('info','warning','critical')),
 check_kind TEXT NOT NULL DEFAULT 'manual' CHECK(check_kind IN ('manual','lead_response_minutes','status_before_logout','no_card_numbers','discount_approval_percent')),
 threshold INTEGER CHECK(threshold IS NULL OR threshold BETWEEN 0 AND 100000),
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
 last_request_id TEXT NOT NULL DEFAULT '',
 created_by TEXT NOT NULL,
 created_at TEXT NOT NULL,
 updated_by TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_work_rules_by_team ON ops_work_rules(enabled,team);
-- Starter rules. INSERT OR IGNORE never overwrites an owner's later edits.
INSERT OR IGNORE INTO ops_work_rules(id,title,description,team,severity,check_kind,threshold,created_by,created_at,updated_by,updated_at) VALUES
 ('rule-lead-response','Respond to new leads quickly','Contact the customer or update the status of every newly assigned lead within the time limit.','sales','warning','lead_response_minutes',30,'system:oversight-seed',strftime('%Y-%m-%dT%H:%M:%fZ','now'),'system:oversight-seed',strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('rule-status-before-logout','Update every assigned lead before logging out','No assigned lead may be left as unreviewed when you sign out for the day.','all','warning','status_before_logout',NULL,'system:oversight-seed',strftime('%Y-%m-%dT%H:%M:%fZ','now'),'system:oversight-seed',strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('rule-no-card-numbers','Never record payment card numbers','Do not type or paste card numbers, CVV codes or bank details into notes, messages or follow-ups. Use the payment provider instead.','all','critical','no_card_numbers',NULL,'system:oversight-seed',strftime('%Y-%m-%dT%H:%M:%fZ','now'),'system:oversight-seed',strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('rule-discount-approval','Large discounts need manager approval','Any discount above the limit (percent of the quoted price) must be approved by your manager before it is offered.','sales','warning','discount_approval_percent',10,'system:oversight-seed',strftime('%Y-%m-%dT%H:%M:%fZ','now'),'system:oversight-seed',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
