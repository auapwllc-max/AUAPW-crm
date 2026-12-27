-- Record pipeline (Phase 2): sales and fulfilment stages, staff tags, the
-- Sales -> Support -> Buying -> Shipping handoff chain, cached AI suggestion
-- cards and stage pre-check outcomes. OPS only. Additive migration: it creates
-- new tables and changes no existing table. ops_deal_handoffs only allows the
-- buying and support departments, so the four-team chain has its own table.
CREATE TABLE IF NOT EXISTS ops_pipeline_config (
 id INTEGER PRIMARY KEY CHECK(id=1),
 activated_at TEXT NOT NULL,
 order_cursor_time TEXT NOT NULL DEFAULT '',
 order_cursor_id TEXT NOT NULL DEFAULT ''
);
-- Reapplying never moves the activation boundary: paid orders from before the
-- first deployment are not bulk-started.
INSERT OR IGNORE INTO ops_pipeline_config(id,activated_at,order_cursor_time) VALUES(1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%d %H:%M:%S','now'));

CREATE TABLE IF NOT EXISTS ops_record_stages (
 module TEXT NOT NULL CHECK(module IN ('leads','orders')),
 record_id TEXT NOT NULL CHECK(length(record_id) BETWEEN 1 AND 200),
 stage TEXT NOT NULL CHECK(stage IN ('new','contacted','quote_sent','follow_up','negotiating','payment_pending','won','lost','paid','support_confirming','buying','ready_to_ship','shipped','delivered')),
 team TEXT NOT NULL CHECK(team IN ('sales','support','buying','shipping')),
 revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
 last_request_id TEXT NOT NULL,
 updated_by TEXT NOT NULL,
 updated_name TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 PRIMARY KEY(module,record_id)
);
CREATE INDEX IF NOT EXISTS ops_record_stages_by_stage ON ops_record_stages(module,stage,updated_at);

CREATE TABLE IF NOT EXISTS ops_record_tags (
 module TEXT NOT NULL CHECK(module IN ('leads','orders')),
 record_id TEXT NOT NULL CHECK(length(record_id) BETWEEN 1 AND 200),
 tags_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags_json)),
 revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
 last_request_id TEXT NOT NULL,
 updated_by TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 PRIMARY KEY(module,record_id)
);

CREATE TABLE IF NOT EXISTS ops_handoff_steps (
 id TEXT PRIMARY KEY,
 module TEXT NOT NULL CHECK(module IN ('leads','orders')),
 record_id TEXT NOT NULL CHECK(length(record_id) BETWEEN 1 AND 200),
 team TEXT NOT NULL CHECK(team IN ('sales','support','buying','shipping')),
 position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 4),
 status TEXT NOT NULL CHECK(status IN ('waiting','queued','assigned','done')),
 assigned_to TEXT NOT NULL DEFAULT '',
 assigned_name TEXT NOT NULL DEFAULT '',
 assigned_at TEXT,
 completed_by TEXT NOT NULL DEFAULT '',
 completed_at TEXT,
 last_request_id TEXT NOT NULL,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 UNIQUE(module,record_id,team),
 UNIQUE(module,record_id,position)
);
CREATE INDEX IF NOT EXISTS ops_handoff_steps_by_owner ON ops_handoff_steps(assigned_to,status,updated_at);
CREATE INDEX IF NOT EXISTS ops_handoff_steps_by_queue ON ops_handoff_steps(team,status,created_at);

-- One cached suggestion per record, stage and stage revision. The AI part is a
-- regular ai_jobs row (same queue, budget and pause behaviour).
CREATE TABLE IF NOT EXISTS ops_record_suggestions (
 module TEXT NOT NULL CHECK(module IN ('leads','orders')),
 record_id TEXT NOT NULL CHECK(length(record_id) BETWEEN 1 AND 200),
 stage TEXT NOT NULL,
 stage_revision INTEGER NOT NULL CHECK(stage_revision>=0),
 team TEXT NOT NULL CHECK(team IN ('sales','support','buying','shipping')),
 ai_team TEXT NOT NULL DEFAULT '',
 job_id TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL CHECK(status IN ('queued','paused','budget','unavailable','linked')),
 created_by TEXT NOT NULL,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 PRIMARY KEY(module,record_id,stage,stage_revision)
);

-- Every stage-change pre-check outcome, allowed or refused. Phase 3 reads this
-- for warnings, escalation and reports. Findings never contain matched text.
CREATE TABLE IF NOT EXISTS ops_stage_prechecks (
 id TEXT PRIMARY KEY,
 request_id TEXT NOT NULL UNIQUE,
 module TEXT NOT NULL CHECK(module IN ('leads','orders')),
 record_id TEXT NOT NULL CHECK(length(record_id) BETWEEN 1 AND 200),
 actor_id TEXT NOT NULL,
 actor_role TEXT NOT NULL,
 team TEXT NOT NULL DEFAULT '',
 action TEXT NOT NULL CHECK(action IN ('set_stage','advance_step')),
 from_stage TEXT NOT NULL DEFAULT '',
 to_stage TEXT NOT NULL DEFAULT '',
 outcome TEXT NOT NULL CHECK(outcome IN ('pass','warning','block')),
 applied INTEGER NOT NULL DEFAULT 0 CHECK(applied IN (0,1)),
 acknowledged INTEGER NOT NULL DEFAULT 0 CHECK(acknowledged IN (0,1)),
 findings_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(findings_json)),
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_stage_prechecks_by_actor ON ops_stage_prechecks(actor_id,created_at);
CREATE INDEX IF NOT EXISTS ops_stage_prechecks_by_outcome ON ops_stage_prechecks(outcome,created_at);
