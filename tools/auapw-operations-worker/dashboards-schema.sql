-- Staff dashboards (December 2026): manager check before Negotiating, per-agent work limits,
-- and per-person access level and assistant switch. OPS only. Additive: new tables only,
-- safe to apply more than once. Apply after pipeline-schema.sql and oversight-schema.sql.

-- A Sales agent's request to move a lead to Negotiating, waiting for a Sales manager or admin.
CREATE TABLE IF NOT EXISTS ops_stage_requests (
 id TEXT PRIMARY KEY,
 module TEXT NOT NULL CHECK(module IN ('leads')),
 record_id TEXT NOT NULL CHECK(length(record_id) BETWEEN 1 AND 200),
 from_stage TEXT NOT NULL DEFAULT '',
 from_revision INTEGER NOT NULL CHECK(from_revision>=0),
 to_stage TEXT NOT NULL CHECK(to_stage IN ('negotiating')),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','declined','superseded')),
 requested_by TEXT NOT NULL,
 requested_name TEXT NOT NULL DEFAULT '',
 decided_by TEXT NOT NULL DEFAULT '',
 decided_name TEXT NOT NULL DEFAULT '',
 decided_at TEXT,
 created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ops_stage_requests_one_pending ON ops_stage_requests(module,record_id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS ops_stage_requests_by_time ON ops_stage_requests(status,created_at);

-- Most open work automatic assignment gives one agent at a time. No row means no limit.
CREATE TABLE IF NOT EXISTS ops_assignment_limits (
 user_id TEXT PRIMARY KEY CHECK(length(user_id) BETWEEN 1 AND 200),
 max_open INTEGER NOT NULL CHECK(max_open BETWEEN 1 AND 500),
 revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
 updated_by TEXT NOT NULL,
 updated_at TEXT NOT NULL
);

-- Limited (only leads and orders assigned to them) or All, and the assistant on/off switch.
-- No row means All with the assistant on, which is how every account works today.
CREATE TABLE IF NOT EXISTS ops_member_access (
 user_id TEXT PRIMARY KEY CHECK(length(user_id) BETWEEN 1 AND 200),
 access_level TEXT NOT NULL DEFAULT 'all' CHECK(access_level IN ('limited','all')),
 assistant_enabled INTEGER NOT NULL DEFAULT 1 CHECK(assistant_enabled IN (0,1)),
 revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
 updated_by TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
