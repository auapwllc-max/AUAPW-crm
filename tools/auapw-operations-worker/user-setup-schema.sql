-- User setup controls (additive, OPS database only). Changes no existing table.
-- Apply after access-plan-schema.sql.

-- Setup chosen on an invitation: the JustCall number and JustCall login email, copied to the
-- person's communication settings when they accept, and whether they join as the team's manager.
CREATE TABLE IF NOT EXISTS ops_invite_setup (
 invite_id TEXT PRIMARY KEY CHECK(length(invite_id) BETWEEN 1 AND 200),
 justcall_line TEXT NOT NULL DEFAULT '' CHECK(length(justcall_line)<=16),
 justcall_email TEXT NOT NULL DEFAULT '' CHECK(length(justcall_email)<=254),
 as_manager INTEGER NOT NULL DEFAULT 0 CHECK(as_manager IN (0,1)),
 created_at TEXT NOT NULL
);

-- Managers the administrator allows to invite team members. No row means not allowed.
CREATE TABLE IF NOT EXISTS ops_invite_permissions (
 user_id TEXT PRIMARY KEY CHECK(length(user_id) BETWEEN 1 AND 200),
 can_invite INTEGER NOT NULL DEFAULT 0 CHECK(can_invite IN (0,1)),
 revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
 updated_by TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
