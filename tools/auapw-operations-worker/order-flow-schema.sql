-- Team workspaces (build phase 3), in OPS only. Each row is one order moving
-- from Billing to Buying & Shipping to Support. A row points at a won lead or
-- an existing order; the source records are never changed.
CREATE TABLE IF NOT EXISTS ops_order_flow (
 id TEXT PRIMARY KEY,
 source_module TEXT NOT NULL CHECK(source_module IN ('leads','orders')),
 source_id TEXT NOT NULL,
 team TEXT NOT NULL CHECK(team IN ('billing','buying_shipping','support','done')),
 stage TEXT NOT NULL CHECK(stage IN ('to_invoice','invoiced','to_source','ready_to_ship','to_follow_up','in_progress','closed')),
 assigned_to TEXT NOT NULL DEFAULT '',
 assigned_name TEXT NOT NULL DEFAULT '',
 tracking_carrier TEXT NOT NULL DEFAULT '' CHECK(length(tracking_carrier)<=60),
 tracking_number TEXT NOT NULL DEFAULT '' CHECK(length(tracking_number)<=80),
 dispute TEXT NOT NULL DEFAULT 'none' CHECK(dispute IN ('none','dispute','chargeback')),
 revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
 last_request_id TEXT NOT NULL,
 created_by TEXT NOT NULL,
 created_at TEXT NOT NULL,
 updated_by TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 UNIQUE(source_module,source_id)
);
CREATE INDEX IF NOT EXISTS ops_order_flow_by_team ON ops_order_flow(team,stage,assigned_to,created_at);
