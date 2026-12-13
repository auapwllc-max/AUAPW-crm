-- Team and access-level assignments for the operations portal, in OPS only.
-- The staging sign-in role (sales/staff/manager/admin) stays the authority for
-- what a person may ever reach. A team row only narrows a Sales or Staff
-- account to its own team's workspaces; it never widens access.
CREATE TABLE IF NOT EXISTS ops_portal_access (
 user_id TEXT PRIMARY KEY,
 team TEXT NOT NULL CHECK(team IN ('sales','billing','buying_shipping','support','marketing','developer')),
 access_level TEXT NOT NULL DEFAULT 'limited' CHECK(access_level IN ('limited','all')),
 assistant_enabled INTEGER NOT NULL DEFAULT 1 CHECK(assistant_enabled IN (0,1)),
 revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
 updated_by TEXT NOT NULL,
 updated_at TEXT NOT NULL
);

-- Most open leads and orders automatic assignment gives one agent at a time.
-- Managers and the administrator set it; no row means no limit.
CREATE TABLE IF NOT EXISTS ops_assignment_limits (
 user_id TEXT PRIMARY KEY,
 max_open INTEGER NOT NULL CHECK(max_open BETWEEN 1 AND 500),
 revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
 updated_by TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
