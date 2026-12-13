-- Team chat and end-of-day reports (dashboard build phase 6), in OPS only.
-- Everyone signed in to the portal reads the same chat. Day reports are posted
-- into it once per agent per report day; a system notice lists agents with no
-- recorded portal activity that day.
CREATE TABLE IF NOT EXISTS ops_team_chat_messages (
 id TEXT PRIMARY KEY,
 kind TEXT NOT NULL CHECK(kind IN ('message','day_report','notice')),
 author_id TEXT NOT NULL,
 author_name TEXT NOT NULL,
 author_role TEXT NOT NULL,
 body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 4000),
 report_date TEXT NOT NULL DEFAULT '',
 report_json TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_team_chat_by_time ON ops_team_chat_messages(created_at DESC,id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS ops_team_chat_one_report ON ops_team_chat_messages(kind,author_id,report_date) WHERE kind<>'message';

-- One row per report day, claimed by the run that posts that day's reports.
CREATE TABLE IF NOT EXISTS ops_day_report_runs (
 report_date TEXT PRIMARY KEY,
 started_at TEXT NOT NULL,
 finished_at TEXT,
 posted INTEGER NOT NULL DEFAULT 0
);
