-- Logistics Control Center: shipments linked to one source order each, the outstanding
-- task checklist per shipment, and the logistics supplier list. OPS only. Additive
-- migration: it creates new tables and changes no existing table. Apply after
-- oversight-schema.sql and pipeline-schema.sql.
--
-- Supplier contact details stay in the source suppliers table. ops_suppliers keeps
-- only a link to that row and a yes/no flag for whether contact details exist.

CREATE TABLE IF NOT EXISTS ops_suppliers (
 id TEXT PRIMARY KEY,
 name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK(length(name) BETWEEN 2 AND 120),
 region TEXT NOT NULL DEFAULT '' CHECK(length(region)<=120),
 specialties_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(specialties_json)),
 source_supplier_id TEXT NOT NULL DEFAULT '' CHECK(length(source_supplier_id)<=200),
 has_contact INTEGER NOT NULL DEFAULT 0 CHECK(has_contact IN (0,1)),
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused','inactive')),
 revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
 last_request_id TEXT NOT NULL,
 created_by TEXT NOT NULL,
 updated_by TEXT NOT NULL,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_suppliers_by_status ON ops_suppliers(status,name);

-- One shipment per source order (UNIQUE order_id), so the logistics view never
-- creates a second copy of an order.
CREATE TABLE IF NOT EXISTS ops_shipments (
 id TEXT PRIMARY KEY,
 reference TEXT NOT NULL UNIQUE CHECK(length(reference) BETWEEN 4 AND 40),
 order_id TEXT NOT NULL UNIQUE CHECK(length(order_id) BETWEEN 1 AND 200),
 order_number TEXT NOT NULL DEFAULT '' CHECK(length(order_number)<=120),
 part_description TEXT NOT NULL DEFAULT '' CHECK(length(part_description)<=300),
 supplier_id TEXT NOT NULL DEFAULT '' CHECK(length(supplier_id)<=200),
 pickup_location TEXT NOT NULL DEFAULT '' CHECK(length(pickup_location)<=200),
 destination TEXT NOT NULL DEFAULT '' CHECK(length(destination)<=200),
 carrier TEXT NOT NULL DEFAULT '' CHECK(length(carrier)<=120),
 tracking_reference TEXT NOT NULL DEFAULT '' CHECK(length(tracking_reference)<=120),
 eta TEXT NOT NULL DEFAULT '' CHECK(eta='' OR eta GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
 status TEXT NOT NULL DEFAULT 'awaiting_pickup' CHECK(status IN ('awaiting_pickup','packaging','quote_review','in_transit','delivered','exception')),
 freight_quote TEXT NOT NULL DEFAULT 'not_requested' CHECK(freight_quote IN ('not_requested','requested','received','approved','declined')),
 insurance TEXT NOT NULL DEFAULT 'pending' CHECK(insurance IN ('pending','recorded')),
 claim TEXT NOT NULL DEFAULT 'not_opened' CHECK(claim IN ('not_opened','damage_found','evidence_collection','submitted','under_review','approved','rejected','closed')),
 notes TEXT NOT NULL DEFAULT '' CHECK(length(notes)<=2000),
 pod_reference TEXT NOT NULL DEFAULT '' CHECK(length(pod_reference)<=200),
 coordinator_id TEXT NOT NULL DEFAULT '' CHECK(length(coordinator_id)<=200),
 coordinator_name TEXT NOT NULL DEFAULT '' CHECK(length(coordinator_name)<=200),
 revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
 last_request_id TEXT NOT NULL,
 created_by TEXT NOT NULL,
 updated_by TEXT NOT NULL,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 delivered_at TEXT
);
CREATE INDEX IF NOT EXISTS ops_shipments_by_status ON ops_shipments(status,updated_at);
CREATE INDEX IF NOT EXISTS ops_shipments_by_coordinator ON ops_shipments(coordinator_id,status);

CREATE TABLE IF NOT EXISTS ops_shipment_tasks (
 shipment_id TEXT NOT NULL,
 task_key TEXT NOT NULL CHECK(task_key IN ('supplier_release','quality_checked','packaging_secured','freight_quote_approved','insurance_recorded','pickup_scheduled','documents_attached','delivery_inspected','proof_of_delivery','claim_resolved')),
 position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 20),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','completed')),
 completed_by TEXT NOT NULL DEFAULT '',
 completed_name TEXT NOT NULL DEFAULT '',
 completed_at TEXT,
 updated_at TEXT NOT NULL,
 PRIMARY KEY(shipment_id,task_key)
);
CREATE INDEX IF NOT EXISTS ops_shipment_tasks_by_status ON ops_shipment_tasks(status,shipment_id);
