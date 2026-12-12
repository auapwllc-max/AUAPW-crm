-- Team chat and notifications for the AUAPW operations portal (OPS database).
-- Additive only: three new tables and their indexes. Safe to apply more than once.

-- Internal messages between AUAPW team members. `channel` is a team channel id
-- (general, sales, support, buying, shipping, finance, managers) or a direct-message key
-- "dm:<id>|<id>" with the two user ids sorted. dm_a/dm_b hold those ids for direct messages.
CREATE TABLE IF NOT EXISTS ops_team_chat_messages (
  id TEXT PRIMARY KEY,
  channel TEXT NOT NULL CHECK(length(channel) BETWEEN 1 AND 420),
  dm_a TEXT NOT NULL DEFAULT '',
  dm_b TEXT NOT NULL DEFAULT '',
  sender_id TEXT NOT NULL CHECK(length(sender_id) BETWEEN 1 AND 200),
  sender_name TEXT NOT NULL DEFAULT '' CHECK(length(sender_name)<=200),
  sender_role TEXT NOT NULL DEFAULT '' CHECK(length(sender_role)<=40),
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 2000),
  request_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_team_chat_channel_time ON ops_team_chat_messages(channel,created_at);
CREATE INDEX IF NOT EXISTS ops_team_chat_dm_a ON ops_team_chat_messages(dm_a,created_at);
CREATE INDEX IF NOT EXISTS ops_team_chat_dm_b ON ops_team_chat_messages(dm_b,created_at);
CREATE INDEX IF NOT EXISTS ops_team_chat_sender_time ON ops_team_chat_messages(sender_id,created_at);

-- When each person last read each channel (drives unread counts).
CREATE TABLE IF NOT EXISTS ops_team_chat_reads (
  user_id TEXT NOT NULL CHECK(length(user_id) BETWEEN 1 AND 200),
  channel TEXT NOT NULL CHECK(length(channel) BETWEEN 1 AND 420),
  seen_at TEXT NOT NULL,
  PRIMARY KEY(user_id,channel)
);

-- When each person last opened the notifications bell.
CREATE TABLE IF NOT EXISTS ops_notification_reads (
  user_id TEXT PRIMARY KEY CHECK(length(user_id) BETWEEN 1 AND 200),
  seen_at TEXT NOT NULL
);
