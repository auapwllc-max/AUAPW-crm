-- Order desk for the AUAPW operations portal (OPS database): the step-by-step order
-- worksheet each team fills in (sale, payment, yard buying, shipping), after-sale
-- cases (returns, replacements, refunds, chargebacks) and the do-not-call yard list.
-- Additive only: three new tables and their indexes. Safe to apply more than once.
-- No card numbers, CVV codes, customer emails, phones or addresses are stored here.

-- One worksheet per order. fields_json holds only the whitelisted worksheet fields.
CREATE TABLE IF NOT EXISTS ops_order_worksheets (
  order_id TEXT PRIMARY KEY CHECK(length(order_id) BETWEEN 1 AND 200),
  fields_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(fields_json) AND json_type(fields_json)='object'),
  revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
  last_request_id TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_order_worksheets_by_update ON ops_order_worksheets(updated_at);

-- After-sale problems on an order. Amounts are whole cents.
CREATE TABLE IF NOT EXISTS ops_order_cases (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL CHECK(length(order_id) BETWEEN 1 AND 200),
  kind TEXT NOT NULL CHECK(kind IN ('return','replacement','refund','chargeback','damage','wrong_part','other')),
  status TEXT NOT NULL CHECK(status IN ('open','waiting_customer','waiting_yard','resolved','won','lost')),
  issue TEXT NOT NULL CHECK(length(issue) BETWEEN 1 AND 1000),
  resolution TEXT NOT NULL DEFAULT '' CHECK(length(resolution)<=1000),
  customer_refund_cents INTEGER NOT NULL DEFAULT 0 CHECK(customer_refund_cents BETWEEN 0 AND 100000000),
  return_shipping_cents INTEGER NOT NULL DEFAULT 0 CHECK(return_shipping_cents BETWEEN 0 AND 100000000),
  replacement_cost_cents INTEGER NOT NULL DEFAULT 0 CHECK(replacement_cost_cents BETWEEN 0 AND 100000000),
  replacement_shipping_cents INTEGER NOT NULL DEFAULT 0 CHECK(replacement_shipping_cents BETWEEN 0 AND 100000000),
  yard_refund_cents INTEGER NOT NULL DEFAULT 0 CHECK(yard_refund_cents BETWEEN 0 AND 100000000),
  part_back TEXT NOT NULL DEFAULT 'unknown' CHECK(part_back IN ('unknown','yes','no','received')),
  revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
  last_request_id TEXT NOT NULL UNIQUE,
  opened_by TEXT NOT NULL,
  opened_name TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL,
  updated_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT
);
CREATE INDEX IF NOT EXISTS ops_order_cases_by_order ON ops_order_cases(order_id,created_at);
CREATE INDEX IF NOT EXISTS ops_order_cases_by_status ON ops_order_cases(status,updated_at);

-- Yards the team must not buy from again (late shipping, bad parts, refused refunds).
CREATE TABLE IF NOT EXISTS ops_dnc_yards (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK(length(name) BETWEEN 2 AND 160),
  reason TEXT NOT NULL DEFAULT '' CHECK(length(reason)<=500),
  created_by TEXT NOT NULL,
  created_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
