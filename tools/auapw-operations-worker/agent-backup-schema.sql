-- AI backup for agents: when an agent is away, an AI answers the customers who text, call or email that agent.
-- Everything here lives in OPS. Apply after comms-schema.sql, crm-schema.sql and routing-schema.sql.
-- Nothing is switched on by this file: the company switch starts off and every agent starts off.
-- Never stored: customer message text, call recordings, card numbers, ID numbers. The AI's own replies are kept
-- for review, and customer numbers are kept only as their last four digits plus a one-way hash.

CREATE TABLE IF NOT EXISTS ops_agent_backup_settings (
 id INTEGER PRIMARY KEY CHECK (id = 1),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
 texts_enabled INTEGER NOT NULL DEFAULT 1 CHECK (texts_enabled IN (0,1)),
 missed_calls_enabled INTEGER NOT NULL DEFAULT 1 CHECK (missed_calls_enabled IN (0,1)),
 email_enabled INTEGER NOT NULL DEFAULT 1 CHECK (email_enabled IN (0,1)),
 max_replies_per_conversation INTEGER NOT NULL DEFAULT 4 CHECK (max_replies_per_conversation BETWEEN 1 AND 20),
 max_replies_per_day INTEGER NOT NULL DEFAULT 150 CHECK (max_replies_per_day BETWEEN 1 AND 1000),
 updated_by TEXT NOT NULL DEFAULT '',
 updated_at TEXT NOT NULL DEFAULT ''
);
INSERT OR IGNORE INTO ops_agent_backup_settings (id, enabled) VALUES (1, 0);

-- One row per agent. cover: 'off' (no AI), 'away' (AI only when the agent is not available), 'always'.
-- justcall_line and email are the agent's own customer-facing number and Gmail address. When empty, the
-- worker falls back to the JustCall line saved in Calls & email settings and the connected Gmail address.
CREATE TABLE IF NOT EXISTS ops_agent_backup_agents (
 user_id TEXT PRIMARY KEY,
 cover TEXT NOT NULL DEFAULT 'off' CHECK (cover IN ('off','away','always')),
 justcall_line TEXT NOT NULL DEFAULT '' CHECK (length(justcall_line) <= 20),
 voice_key TEXT NOT NULL DEFAULT '' CHECK (length(voice_key) <= 40),
 updated_by TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_agent_backup_agents_line ON ops_agent_backup_agents(justcall_line);
CREATE UNIQUE INDEX IF NOT EXISTS ops_agent_backup_agents_voice ON ops_agent_backup_agents(voice_key) WHERE voice_key <> '';

-- Every webhook event and email the AI looked at, once. event_key makes repeated JustCall deliveries harmless.
-- outcome: replied, handed_off, skipped, refused. contact_hash ties a conversation together without keeping the number.
CREATE TABLE IF NOT EXISTS ops_agent_backup_events (
 id TEXT PRIMARY KEY,
 event_key TEXT NOT NULL UNIQUE,
 channel TEXT NOT NULL CHECK (channel IN ('sms','missed_call','email','voice')),
 agent_id TEXT NOT NULL DEFAULT '',
 agent_name TEXT NOT NULL DEFAULT '',
 contact_hash TEXT NOT NULL DEFAULT '',
 contact_last4 TEXT NOT NULL DEFAULT '' CHECK (length(contact_last4) <= 12),
 outcome TEXT NOT NULL CHECK (outcome IN ('replied','handed_off','skipped','refused')),
 reason TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 200),
 reply TEXT NOT NULL DEFAULT '' CHECK (length(reply) <= 4000),
 needs_follow_up INTEGER NOT NULL DEFAULT 0 CHECK (needs_follow_up IN (0,1)),
 followed_up_by TEXT NOT NULL DEFAULT '',
 followed_up_at TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_agent_backup_events_recent ON ops_agent_backup_events(created_at);
CREATE INDEX IF NOT EXISTS ops_agent_backup_events_agent ON ops_agent_backup_events(agent_id, needs_follow_up, created_at);
CREATE INDEX IF NOT EXISTS ops_agent_backup_events_contact ON ops_agent_backup_events(contact_hash, channel, created_at);

-- Customers who replied STOP. The AI never texts them again.
CREATE TABLE IF NOT EXISTS ops_agent_backup_optouts (
 contact_hash TEXT PRIMARY KEY,
 created_at TEXT NOT NULL
);
