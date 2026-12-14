-- One-time migration for an OPS database that already has ops_record_stages from
-- pipeline-schema.sql: lets leads use the Negotiating and Payment pending stages.
-- SQLite cannot change a CHECK constraint in place, so the table is rebuilt with the
-- same columns and every existing row is copied. Safe to apply more than once.
CREATE TABLE IF NOT EXISTS ops_record_stages_next (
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
INSERT OR REPLACE INTO ops_record_stages_next(module,record_id,stage,team,revision,last_request_id,updated_by,updated_name,created_at,updated_at)
 SELECT module,record_id,stage,team,revision,last_request_id,updated_by,updated_name,created_at,updated_at FROM ops_record_stages;
DROP TABLE ops_record_stages;
ALTER TABLE ops_record_stages_next RENAME TO ops_record_stages;
CREATE INDEX IF NOT EXISTS ops_record_stages_by_stage ON ops_record_stages(module,stage,updated_at);
