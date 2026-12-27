-- Inventory catalog editing (brand -> model -> part browser and product editor). OPS only.
-- Additive migration: it creates new ops_catalog_* tables and one settings row, and changes no
-- existing table. Source products in the staging database are read, never written. Edits are kept
-- here as an overlay and as change sets waiting for a separately approved website publish step.
CREATE TABLE IF NOT EXISTS ops_catalog_product_edits (
 product_id TEXT PRIMARY KEY CHECK(length(product_id) BETWEEN 1 AND 200),
 values_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(values_json) AND json_type(values_json)='object'),
 revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
 last_request_id TEXT NOT NULL,
 updated_by TEXT NOT NULL,
 updated_name TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
);

-- One row per changed field per save: who changed what, from which value to which value, and when.
CREATE TABLE IF NOT EXISTS ops_catalog_field_history (
 id TEXT PRIMARY KEY,
 product_id TEXT NOT NULL CHECK(length(product_id) BETWEEN 1 AND 200),
 request_id TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
 field TEXT NOT NULL CHECK(length(field) BETWEEN 1 AND 60),
 old_json TEXT NOT NULL CHECK(json_valid(old_json)),
 new_json TEXT NOT NULL CHECK(json_valid(new_json)),
 actor_id TEXT NOT NULL,
 actor_name TEXT NOT NULL DEFAULT '',
 actor_role TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_catalog_field_history_by_product ON ops_catalog_field_history(product_id,created_at);
CREATE INDEX IF NOT EXISTS ops_catalog_field_history_by_field ON ops_catalog_field_history(product_id,field,created_at);

-- Every save becomes a change set waiting for the website publish step. Publishing is disabled
-- until the owner approves it (settings.website_sync_enabled), and no website target is bound.
CREATE TABLE IF NOT EXISTS ops_catalog_publish_queue (
 id TEXT PRIMARY KEY,
 product_id TEXT NOT NULL CHECK(length(product_id) BETWEEN 1 AND 200),
 request_id TEXT NOT NULL UNIQUE,
 revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
 changes_json TEXT NOT NULL CHECK(json_valid(changes_json) AND json_type(changes_json)='array'),
 status TEXT NOT NULL DEFAULT 'pending_publish' CHECK(status IN ('pending_publish','published','discarded','failed')),
 created_by TEXT NOT NULL,
 created_name TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_catalog_publish_queue_by_status ON ops_catalog_publish_queue(status,created_at);
CREATE INDEX IF NOT EXISTS ops_catalog_publish_queue_by_product ON ops_catalog_publish_queue(product_id,created_at);

-- Derived browse index: one row per source product with its make, model, year range and list
-- values (source row plus saved edits). Rebuilt in batches from the staging catalog.
CREATE TABLE IF NOT EXISTS ops_catalog_index (
 product_id TEXT PRIMARY KEY CHECK(length(product_id) BETWEEN 1 AND 200),
 name TEXT NOT NULL DEFAULT '',
 sku TEXT NOT NULL DEFAULT '',
 make TEXT NOT NULL DEFAULT '',
 make_slug TEXT NOT NULL DEFAULT '',
 model TEXT NOT NULL DEFAULT '',
 model_slug TEXT NOT NULL DEFAULT '',
 year_from INTEGER,
 year_to INTEGER,
 part_type TEXT NOT NULL DEFAULT '',
 price_cents INTEGER,
 stock_qty INTEGER,
 availability TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT '',
 image_url TEXT NOT NULL DEFAULT '',
 edited INTEGER NOT NULL DEFAULT 0 CHECK(edited IN (0,1)),
 run_id TEXT NOT NULL DEFAULT '',
 indexed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_catalog_index_by_make ON ops_catalog_index(make_slug,model_slug);
CREATE INDEX IF NOT EXISTS ops_catalog_index_by_run ON ops_catalog_index(run_id);

CREATE TABLE IF NOT EXISTS ops_catalog_index_state (
 id INTEGER PRIMARY KEY CHECK(id=1),
 run_id TEXT NOT NULL DEFAULT '',
 cursor TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT 'empty' CHECK(status IN ('empty','running','ready')),
 indexed INTEGER NOT NULL DEFAULT 0 CHECK(indexed>=0),
 started_at TEXT,
 finished_at TEXT,
 updated_by TEXT NOT NULL DEFAULT ''
);
INSERT OR IGNORE INTO ops_catalog_index_state(id) VALUES(1);

-- Website sync stays off until the owner approves it. INSERT OR IGNORE never re-enables or
-- overwrites a later decision; the portal has no control that turns it on.
INSERT OR IGNORE INTO settings(key,value,updated_by) VALUES('website_sync_enabled','false','system:inventory-schema');
