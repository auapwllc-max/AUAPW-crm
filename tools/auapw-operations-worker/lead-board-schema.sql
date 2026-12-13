-- Portal-owned sales stage for each lead (build phase 2), in OPS only. The
-- source lead row in the staging database is never changed.
CREATE TABLE IF NOT EXISTS ops_lead_stages (
 record_id TEXT PRIMARY KEY,
 stage TEXT NOT NULL CHECK(stage IN ('new','contacted','quote_sent','negotiating','payment_pending','won','lost')),
 lost_reason TEXT NOT NULL DEFAULT '' CHECK(length(lost_reason)<=500),
 revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
 last_request_id TEXT NOT NULL,
 updated_by TEXT NOT NULL,
 updated_by_name TEXT NOT NULL DEFAULT '',
 updated_at TEXT NOT NULL,
 CHECK(stage<>'lost' OR length(trim(lost_reason))>0)
);
CREATE INDEX IF NOT EXISTS ops_lead_stages_by_stage ON ops_lead_stages(stage,updated_at);

-- Manager check (build phase 5): an agent's move to Negotiating waits here
-- until a manager or the administrator approves or declines it.
CREATE TABLE IF NOT EXISTS ops_lead_stage_requests (
 id TEXT PRIMARY KEY,
 record_id TEXT NOT NULL,
 from_stage TEXT NOT NULL,
 to_stage TEXT NOT NULL CHECK(to_stage IN ('negotiating')),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','declined','superseded')),
 request_id TEXT NOT NULL UNIQUE,
 requested_by TEXT NOT NULL,
 requested_by_name TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL,
 decided_by TEXT NOT NULL DEFAULT '',
 decided_by_name TEXT NOT NULL DEFAULT '',
 decided_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ops_lead_stage_requests_one_pending ON ops_lead_stage_requests(record_id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS ops_lead_stage_requests_by_status ON ops_lead_stage_requests(status,created_at);
