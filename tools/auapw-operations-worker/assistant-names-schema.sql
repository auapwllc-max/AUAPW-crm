-- "Popat" AI names: each user may rename the team AIs they are allowed to use.
-- Additive only. Apply to the OPS (staging operations) database.
CREATE TABLE IF NOT EXISTS ops_assistant_names (
  user_id TEXT NOT NULL,
  assistant_id TEXT NOT NULL CHECK (assistant_id IN ('main','sales','support','buying','shipping','logistics')),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 40),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, assistant_id)
);
