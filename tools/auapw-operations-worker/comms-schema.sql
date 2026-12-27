-- Gmail and JustCall for the AUAPW operations portal (OPS database).
-- Each teammate connects their own Gmail: only an encrypted Google refresh token, the Gmail
-- address and connection times are kept. Message bodies stay in Gmail and JustCall; the log
-- below keeps only who sent what kind of message to which contact, for daily limits and retries.
-- Additive only: three new tables and their indexes. Safe to apply more than once.
CREATE TABLE IF NOT EXISTS ops_gmail_accounts (
  user_id TEXT PRIMARY KEY,
  email TEXT NOT NULL CHECK(length(email) BETWEEN 3 AND 254),
  token_cipher TEXT NOT NULL CHECK(length(token_cipher) BETWEEN 16 AND 4000),
  token_iv TEXT NOT NULL CHECK(length(token_iv) BETWEEN 8 AND 64),
  scopes TEXT NOT NULL DEFAULT '',
  connected_at TEXT NOT NULL,
  last_used_at TEXT,
  last_error TEXT NOT NULL DEFAULT '' CHECK(length(last_error)<=300)
);

-- One row per "Connect Gmail" click, deleted when used. Expires after 10 minutes.
CREATE TABLE IF NOT EXISTS ops_gmail_oauth_states (
  state_hash TEXT PRIMARY KEY,
  nonce_hash TEXT NOT NULL,
  verifier TEXT NOT NULL,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL DEFAULT '',
  user_role TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_gmail_oauth_states_by_expiry ON ops_gmail_oauth_states(expires_at);

CREATE TABLE IF NOT EXISTS ops_comms_log (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  channel TEXT NOT NULL CHECK(channel IN ('gmail','sms')),
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL DEFAULT '',
  contact TEXT NOT NULL CHECK(length(contact) BETWEEN 3 AND 254),
  subject TEXT NOT NULL DEFAULT '' CHECK(length(subject)<=200),
  provider_id TEXT NOT NULL DEFAULT '' CHECK(length(provider_id)<=200),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_comms_log_by_user ON ops_comms_log(user_id,channel,created_at);
CREATE INDEX IF NOT EXISTS ops_comms_log_by_contact ON ops_comms_log(contact,created_at);
