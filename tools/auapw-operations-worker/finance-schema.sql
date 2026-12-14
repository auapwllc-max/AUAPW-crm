-- Team invitations, the finance desk (invoices and recorded payments) and the CRM email log.
-- Operations database only. No card numbers, bank account numbers or passwords are stored here:
-- invitation tokens are kept as SHA-256 hashes and payment references are processor or check references.
CREATE TABLE IF NOT EXISTS ops_user_invites (
 id TEXT PRIMARY KEY,
 request_id TEXT NOT NULL UNIQUE,
 token_hash TEXT NOT NULL UNIQUE CHECK(length(token_hash)=64),
 email TEXT NOT NULL CHECK(length(email) BETWEEN 3 AND 254),
 name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 120),
 dashboard TEXT NOT NULL CHECK(dashboard IN ('sales','support','finance','buying_shipping')),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','revoked')),
 email_status TEXT NOT NULL DEFAULT 'not_sent' CHECK(email_status IN ('sent','not_configured','failed','not_sent')),
 user_id TEXT,
 created_by TEXT NOT NULL,
 created_by_name TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL,
 expires_at TEXT NOT NULL,
 accepted_at TEXT,
 revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS ops_user_invites_by_email ON ops_user_invites(email,status);

CREATE TABLE IF NOT EXISTS ops_finance_members (
 user_id TEXT PRIMARY KEY CHECK(length(user_id) BETWEEN 1 AND 200),
 updated_by TEXT NOT NULL,
 updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ops_invoices (
 id TEXT PRIMARY KEY,
 request_id TEXT NOT NULL UNIQUE,
 number TEXT NOT NULL UNIQUE,
 customer_name TEXT NOT NULL CHECK(length(customer_name) BETWEEN 1 AND 160),
 customer_email TEXT NOT NULL DEFAULT '' CHECK(length(customer_email)<=254),
 customer_phone TEXT NOT NULL DEFAULT '' CHECK(length(customer_phone)<=40),
 order_ref TEXT NOT NULL DEFAULT '' CHECK(length(order_ref)<=120),
 items_json TEXT NOT NULL,
 subtotal_cents INTEGER NOT NULL CHECK(subtotal_cents>=0),
 tax_cents INTEGER NOT NULL DEFAULT 0 CHECK(tax_cents>=0),
 shipping_cents INTEGER NOT NULL DEFAULT 0 CHECK(shipping_cents>=0),
 total_cents INTEGER NOT NULL CHECK(total_cents>=0),
 paid_cents INTEGER NOT NULL DEFAULT 0 CHECK(paid_cents>=0),
 status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','sent','partial','paid','void')),
 due_date TEXT NOT NULL DEFAULT '',
 notes TEXT NOT NULL DEFAULT '' CHECK(length(notes)<=2000),
 created_by TEXT NOT NULL,
 created_by_name TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL,
 sent_at TEXT,
 updated_at TEXT NOT NULL,
 void_reason TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ops_invoices_by_status ON ops_invoices(status,created_at);

CREATE TABLE IF NOT EXISTS ops_invoice_payments (
 id TEXT PRIMARY KEY,
 request_id TEXT NOT NULL UNIQUE,
 invoice_id TEXT NOT NULL REFERENCES ops_invoices(id),
 method TEXT NOT NULL,
 amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
 reference TEXT NOT NULL DEFAULT '' CHECK(length(reference)<=120),
 received_at TEXT NOT NULL,
 note TEXT NOT NULL DEFAULT '' CHECK(length(note)<=500),
 recorded_by TEXT NOT NULL,
 recorded_by_name TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_invoice_payments_by_invoice ON ops_invoice_payments(invoice_id,created_at);

CREATE TABLE IF NOT EXISTS ops_email_messages (
 id TEXT PRIMARY KEY,
 request_id TEXT NOT NULL UNIQUE,
 to_email TEXT NOT NULL CHECK(length(to_email) BETWEEN 3 AND 254),
 subject TEXT NOT NULL CHECK(length(subject) BETWEEN 1 AND 200),
 body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 10000),
 related_type TEXT NOT NULL DEFAULT '' CHECK(length(related_type)<=40),
 related_id TEXT NOT NULL DEFAULT '' CHECK(length(related_id)<=200),
 status TEXT NOT NULL CHECK(status IN ('sent','not_configured','failed')),
 provider_id TEXT NOT NULL DEFAULT '',
 sent_by TEXT NOT NULL,
 sent_by_name TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_email_messages_by_contact ON ops_email_messages(to_email,created_at);
CREATE INDEX IF NOT EXISTS ops_email_messages_by_sender ON ops_email_messages(sent_by,created_at);
