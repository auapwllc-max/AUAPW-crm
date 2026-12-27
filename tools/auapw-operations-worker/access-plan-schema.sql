-- Access plan follow-up (additive, OPS database only). Changes no existing table.
-- Apply after finance-schema.sql (which creates ops_user_invites).

-- Sales Dialer switch per person. No row means the dialer stays on, so applying
-- this file changes nothing until an administrator switches someone off.
CREATE TABLE IF NOT EXISTS ops_dialer_access (
 user_id TEXT PRIMARY KEY CHECK(length(user_id) BETWEEN 1 AND 200),
 dialer_enabled INTEGER NOT NULL DEFAULT 1 CHECK(dialer_enabled IN (0,1)),
 revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
 updated_by TEXT NOT NULL,
 updated_at TEXT NOT NULL
);

-- Phone number given on an invitation, saved to the new account when the person accepts.
CREATE TABLE IF NOT EXISTS ops_invite_contacts (
 invite_id TEXT PRIMARY KEY CHECK(length(invite_id) BETWEEN 1 AND 200),
 phone TEXT NOT NULL CHECK(length(phone) BETWEEN 8 AND 16),
 created_at TEXT NOT NULL
);

-- Choices made on the invitation form, applied when the person accepts.
CREATE TABLE IF NOT EXISTS ops_invite_options (
 invite_id TEXT PRIMARY KEY CHECK(length(invite_id) BETWEEN 1 AND 200),
 assistant_enabled INTEGER NOT NULL DEFAULT 1 CHECK(assistant_enabled IN (0,1)),
 dialer_enabled INTEGER NOT NULL DEFAULT 1 CHECK(dialer_enabled IN (0,1)),
 job_title TEXT NOT NULL DEFAULT '' CHECK(length(job_title)<=120),
 created_at TEXT NOT NULL
);
