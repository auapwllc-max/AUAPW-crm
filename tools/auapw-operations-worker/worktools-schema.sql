-- Agent work tools, in OPS only: tags managers create, and part prices agents found (for example on car-part.com).
-- Prices are typed in by a teammate from a site they searched; nothing is pulled from other websites automatically.
CREATE TABLE IF NOT EXISTS ops_custom_tags (
  key TEXT PRIMARY KEY CHECK (key GLOB 'c_*' AND length(key) BETWEEN 3 AND 48),
  label TEXT NOT NULL CHECK (length(label) BETWEEN 2 AND 40),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_custom_tags_active ON ops_custom_tags(active,created_at);

CREATE TABLE IF NOT EXISTS ops_part_prices (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  module TEXT NOT NULL CHECK (module IN ('leads','orders')),
  record_id TEXT NOT NULL CHECK (length(record_id) BETWEEN 1 AND 200),
  source TEXT NOT NULL CHECK (source IN ('car-part.com','other')),
  seller TEXT NOT NULL CHECK (length(seller) BETWEEN 1 AND 120),
  price_cents INTEGER NOT NULL CHECK (price_cents BETWEEN 1 AND 10000000),
  miles INTEGER CHECK (miles IS NULL OR miles BETWEEN 0 AND 2000000),
  grade TEXT NOT NULL DEFAULT '' CHECK (length(grade) <= 40),
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','removed')),
  created_by TEXT NOT NULL,
  created_name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_part_prices_by_record ON ops_part_prices(module,record_id,status,price_cents);
