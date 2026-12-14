-- Support team review queue (OPS database). Additive only; safe to apply more than once.
-- New Google Business Profile, Trustpilot and BBB reviews reach info@auapw.com as notification
-- emails. The portal reads those emails from one connected Gmail mailbox (read-only), adds each
-- review here once, and assigns it to an available Support team member. Replies are written in
-- the portal and posted by the agent on the review site; nothing here posts to a review site.
-- Apply after collaboration-schema.sql (Support department), routing-schema.sql (availability)
-- and comms-schema.sql (connected Gmail accounts).
CREATE TABLE IF NOT EXISTS ops_support_reviews (
 id TEXT PRIMARY KEY,
 provider TEXT NOT NULL CHECK(provider IN ('google','trustpilot','bbb')),
 source TEXT NOT NULL CHECK(source IN ('email','manual')),
 source_key TEXT NOT NULL CHECK(length(source_key) BETWEEN 1 AND 200),
 provider_review_id TEXT NOT NULL DEFAULT '' CHECK(length(provider_review_id)<=200),
 reviewer TEXT NOT NULL DEFAULT '' CHECK(length(reviewer)<=200),
 stars INTEGER CHECK(stars IS NULL OR stars BETWEEN 1 AND 5),
 body TEXT NOT NULL DEFAULT '' CHECK(length(body)<=4000),
 reply_url TEXT NOT NULL DEFAULT '' CHECK(length(reply_url)<=1000),
 received_at TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','assigned','replied','closed')),
 assigned_to TEXT NOT NULL DEFAULT '',
 assigned_name TEXT NOT NULL DEFAULT '',
 assigned_at TEXT,
 draft TEXT NOT NULL DEFAULT '' CHECK(length(draft)<=4000),
 reply TEXT NOT NULL DEFAULT '' CHECK(length(reply)<=4000),
 done_by TEXT NOT NULL DEFAULT '',
 done_name TEXT NOT NULL DEFAULT '',
 done_at TEXT,
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
 created_by TEXT NOT NULL,
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 UNIQUE(provider,source,source_key)
);
CREATE INDEX IF NOT EXISTS ops_support_reviews_queue ON ops_support_reviews(status,assigned_to,received_at);
CREATE INDEX IF NOT EXISTS ops_support_reviews_by_owner ON ops_support_reviews(assigned_to,status);

-- One row: which portal account's connected Gmail holds the review emails, and the last check.
CREATE TABLE IF NOT EXISTS ops_support_review_intake (
 id INTEGER PRIMARY KEY CHECK(id=1),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 mailbox_user_id TEXT NOT NULL DEFAULT '',
 mailbox_email TEXT NOT NULL DEFAULT '',
 checked_through TEXT,
 last_checked_at TEXT,
 last_state TEXT NOT NULL DEFAULT '' CHECK(length(last_state)<=40),
 last_message TEXT NOT NULL DEFAULT '' CHECK(length(last_message)<=300),
 revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
 updated_by TEXT NOT NULL DEFAULT '',
 updated_at TEXT NOT NULL
);
INSERT OR IGNORE INTO ops_support_review_intake(id,updated_at) VALUES(1,strftime('%Y-%m-%dT%H:%M:%fZ','now'));

-- Round-robin memory: the Support member who waited longest since their last review goes next.
CREATE TABLE IF NOT EXISTS ops_support_review_turns (
 user_id TEXT PRIMARY KEY,
 last_assigned_at TEXT NOT NULL
);
