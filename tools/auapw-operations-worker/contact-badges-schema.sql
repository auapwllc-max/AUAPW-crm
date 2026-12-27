-- Contact badges for the AUAPW operations portal (OPS database): the company's own
-- contact channels (website, phone, WhatsApp, Facebook, marketplace stores, ...) shown as
-- a badge with a platform name, a link and a small logo. Admins configure them; staff copy
-- the links to customers; badges marked public appear on the public /contact and /reviews pages.
-- Additive only: one new table and its index. Safe to apply more than once.
-- Only the company's own public contact links are stored here, never customer details.
CREATE TABLE IF NOT EXISTS ops_contact_badges (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL CHECK(length(platform) BETWEEN 2 AND 40),
  url TEXT NOT NULL CHECK(length(url) BETWEEN 5 AND 500),
  logo TEXT NOT NULL DEFAULT '' CHECK(length(logo)<=70000),
  is_public INTEGER NOT NULL DEFAULT 1 CHECK(is_public IN (0,1)),
  sort INTEGER NOT NULL DEFAULT 0 CHECK(sort BETWEEN 0 AND 1000),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision BETWEEN 1 AND 2147483647),
  created_by TEXT NOT NULL,
  created_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_name TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_contact_badges_by_order ON ops_contact_badges(is_public,sort);
