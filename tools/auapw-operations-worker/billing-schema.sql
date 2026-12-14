-- Branded quotes and invoices, customer approval and ID checks before phone charges, card gateway
-- transactions, payment settings with two-person approval, bank statement matching and agent rule warnings.
-- Operations database only. Apply after schema.sql, oversight-schema.sql, pipeline-schema.sql and finance-schema.sql.
--
-- What is never stored here: card numbers, card security codes, bank account or routing numbers of customers,
-- government ID numbers or ID images. A card payment is keyed on the gateway's own secure page; this database
-- keeps the gateway transaction ID, the card brand and the last four digits only. An ID check keeps who checked
-- it, how, the kind of ID and whether the name matched the cardholder, never the ID itself.
-- Customer links (quote and invoice pages) are kept as SHA-256 hashes of a random token.

CREATE TABLE IF NOT EXISTS ops_quotes (
 id TEXT PRIMARY KEY,
 request_id TEXT NOT NULL UNIQUE,
 number TEXT NOT NULL UNIQUE,
 customer_name TEXT NOT NULL CHECK(length(customer_name) BETWEEN 1 AND 160),
 customer_email TEXT NOT NULL DEFAULT '' CHECK(length(customer_email)<=254),
 customer_phone TEXT NOT NULL DEFAULT '' CHECK(length(customer_phone)<=40),
 vehicle TEXT NOT NULL DEFAULT '' CHECK(length(vehicle)<=200),
 lead_ref TEXT NOT NULL DEFAULT '' CHECK(length(lead_ref)<=120),
 items_json TEXT NOT NULL,
 subtotal_cents INTEGER NOT NULL CHECK(subtotal_cents>=0),
 discount_cents INTEGER NOT NULL DEFAULT 0 CHECK(discount_cents>=0),
 tax_cents INTEGER NOT NULL DEFAULT 0 CHECK(tax_cents>=0),
 shipping_cents INTEGER NOT NULL DEFAULT 0 CHECK(shipping_cents>=0),
 total_cents INTEGER NOT NULL CHECK(total_cents>0),
 warranty TEXT NOT NULL DEFAULT '' CHECK(length(warranty)<=300),
 terms TEXT NOT NULL DEFAULT '' CHECK(length(terms)<=2000),
 valid_until TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','sent','accepted','declined','converted','void')),
 public_token_hash TEXT UNIQUE CHECK(public_token_hash IS NULL OR length(public_token_hash)=64),
 accepted_name TEXT NOT NULL DEFAULT '' CHECK(length(accepted_name)<=160),
 accepted_at TEXT,
 invoice_id TEXT,
 created_by TEXT NOT NULL,
 created_by_name TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL,
 sent_at TEXT,
 updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_quotes_by_owner ON ops_quotes(created_by,created_at);
CREATE INDEX IF NOT EXISTS ops_quotes_by_status ON ops_quotes(status,created_at);

-- One row per invoice that uses branded sending, customer payment options, approval or an ID check.
-- Kept beside ops_invoices so the finance desk's own table is unchanged.
CREATE TABLE IF NOT EXISTS ops_invoice_billing (
 invoice_id TEXT PRIMARY KEY REFERENCES ops_invoices(id),
 quote_id TEXT,
 owner_id TEXT NOT NULL,
 owner_name TEXT NOT NULL DEFAULT '',
 public_token_hash TEXT UNIQUE CHECK(public_token_hash IS NULL OR length(public_token_hash)=64),
 options_json TEXT NOT NULL DEFAULT '[]',
 pay_later_url TEXT NOT NULL DEFAULT '' CHECK(length(pay_later_url)<=500),
 emi_url TEXT NOT NULL DEFAULT '' CHECK(length(emi_url)<=500),
 approval_status TEXT NOT NULL DEFAULT 'none' CHECK(approval_status IN ('none','approved','withdrawn')),
 approved_name TEXT NOT NULL DEFAULT '' CHECK(length(approved_name)<=160),
 approved_cents INTEGER NOT NULL DEFAULT 0 CHECK(approved_cents>=0),
 approved_at TEXT,
 approved_from TEXT NOT NULL DEFAULT '' CHECK(length(approved_from)<=300),
 id_status TEXT NOT NULL DEFAULT 'none' CHECK(id_status IN ('none','matched','not_matched')),
 id_method TEXT NOT NULL DEFAULT '' CHECK(id_method IN ('','video_call','in_person','verification_service')),
 id_type TEXT NOT NULL DEFAULT '' CHECK(id_type IN ('','drivers_license','state_id','passport','military_id','other_government')),
 id_name_on_card TEXT NOT NULL DEFAULT '' CHECK(length(id_name_on_card)<=160),
 id_checked_by TEXT NOT NULL DEFAULT '',
 id_checked_by_name TEXT NOT NULL DEFAULT '',
 id_checked_at TEXT,
 sent_at TEXT,
 updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ops_gateway_transactions (
 id TEXT PRIMARY KEY,
 gateway TEXT NOT NULL CHECK(gateway IN ('authorize_net')),
 transaction_id TEXT NOT NULL CHECK(length(transaction_id) BETWEEN 1 AND 40),
 invoice_id TEXT,
 invoice_number TEXT NOT NULL DEFAULT '',
 channel TEXT NOT NULL DEFAULT 'online' CHECK(channel IN ('online','phone','unknown')),
 amount_cents INTEGER NOT NULL CHECK(amount_cents>=0),
 status TEXT NOT NULL DEFAULT '',
 approved INTEGER NOT NULL DEFAULT 0 CHECK(approved IN (0,1)),
 card_brand TEXT NOT NULL DEFAULT '' CHECK(length(card_brand)<=30),
 card_last4 TEXT NOT NULL DEFAULT '' CHECK(card_last4='' OR (length(card_last4)=4 AND card_last4 NOT GLOB '*[^0-9]*')),
 billing_name TEXT NOT NULL DEFAULT '' CHECK(length(billing_name)<=160),
 payment_id TEXT,
 name_matches_id INTEGER CHECK(name_matches_id IS NULL OR name_matches_id IN (0,1)),
 received_at TEXT NOT NULL,
 UNIQUE(gateway,transaction_id)
);
CREATE INDEX IF NOT EXISTS ops_gateway_transactions_by_invoice ON ops_gateway_transactions(invoice_id,received_at);

-- Started phone charges: which staff member opened the secure card page for which invoice.
CREATE TABLE IF NOT EXISTS ops_gateway_sessions (
 id TEXT PRIMARY KEY,
 invoice_id TEXT NOT NULL,
 channel TEXT NOT NULL CHECK(channel IN ('online','phone')),
 amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
 started_by TEXT NOT NULL DEFAULT '',
 started_by_name TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_gateway_sessions_by_invoice ON ops_gateway_sessions(invoice_id,created_at);

-- Customer-facing payment details (Zelle, bank transfer, wire, pay later, EMI). A change takes effect only after
-- a second administrator or manager approves it, because changed bank details are a common payment scam.
CREATE TABLE IF NOT EXISTS ops_payment_settings (
 key TEXT PRIMARY KEY CHECK(key IN ('zelle','bank_transfer','wire','pay_later','emi','check','card_online')),
 value_json TEXT NOT NULL,
 approved_by TEXT NOT NULL,
 approved_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ops_payment_setting_changes (
 id TEXT PRIMARY KEY,
 request_id TEXT NOT NULL UNIQUE,
 key TEXT NOT NULL CHECK(key IN ('zelle','bank_transfer','wire','pay_later','emi','check','card_online')),
 value_json TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
 proposed_by TEXT NOT NULL,
 proposed_by_name TEXT NOT NULL DEFAULT '',
 proposed_at TEXT NOT NULL,
 decided_by TEXT NOT NULL DEFAULT '',
 decided_by_name TEXT NOT NULL DEFAULT '',
 decided_at TEXT
);
CREATE INDEX IF NOT EXISTS ops_payment_setting_changes_by_status ON ops_payment_setting_changes(status,proposed_at);

-- Bank statement lines imported by finance. Long digit runs in descriptions are masked before saving.
CREATE TABLE IF NOT EXISTS ops_bank_imports (
 id TEXT PRIMARY KEY,
 request_id TEXT NOT NULL UNIQUE,
 account_label TEXT NOT NULL CHECK(length(account_label) BETWEEN 1 AND 60),
 file_name TEXT NOT NULL DEFAULT '' CHECK(length(file_name)<=120),
 line_count INTEGER NOT NULL DEFAULT 0,
 skipped_count INTEGER NOT NULL DEFAULT 0,
 imported_by TEXT NOT NULL,
 imported_by_name TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ops_bank_lines (
 id TEXT PRIMARY KEY,
 import_id TEXT NOT NULL REFERENCES ops_bank_imports(id),
 account_label TEXT NOT NULL,
 fingerprint TEXT NOT NULL UNIQUE CHECK(length(fingerprint)=64),
 posted_date TEXT NOT NULL CHECK(posted_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
 description TEXT NOT NULL DEFAULT '' CHECK(length(description)<=300),
 amount_cents INTEGER NOT NULL CHECK(amount_cents<>0),
 category TEXT NOT NULL DEFAULT '' CHECK(category IN ('','customer_payment','card_settlement','yard_purchase','shipping','refund','chargeback','processor_fee','payroll','rent_utilities','tax','owner_transfer','other')),
 match_status TEXT NOT NULL DEFAULT 'unmatched' CHECK(match_status IN ('unmatched','matched','ignored')),
 matched_payment_ids TEXT NOT NULL DEFAULT '[]',
 matched_by TEXT NOT NULL DEFAULT '',
 note TEXT NOT NULL DEFAULT '' CHECK(length(note)<=300),
 updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_bank_lines_by_date ON ops_bank_lines(posted_date);
CREATE INDEX IF NOT EXISTS ops_bank_lines_by_status ON ops_bank_lines(match_status,posted_date);

-- Agent rule warnings and suspicious-activity alerts from quotes, invoices and payments.
-- Pipeline pre-check warnings stay in ops_stage_prechecks and are counted alongside these.
CREATE TABLE IF NOT EXISTS ops_compliance_events (
 id TEXT PRIMARY KEY,
 actor_id TEXT NOT NULL,
 actor_name TEXT NOT NULL DEFAULT '',
 actor_role TEXT NOT NULL DEFAULT '',
 rule_code TEXT NOT NULL CHECK(length(rule_code) BETWEEN 1 AND 60),
 kind TEXT NOT NULL CHECK(kind IN ('warning','suspicious')),
 record_type TEXT NOT NULL DEFAULT '' CHECK(length(record_type)<=30),
 record_id TEXT NOT NULL DEFAULT '' CHECK(length(record_id)<=200),
 detail TEXT NOT NULL DEFAULT '' CHECK(length(detail)<=300),
 reviewed_by TEXT NOT NULL DEFAULT '',
 reviewed_by_name TEXT NOT NULL DEFAULT '',
 reviewed_at TEXT,
 review_note TEXT NOT NULL DEFAULT '' CHECK(length(review_note)<=300),
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ops_compliance_events_by_actor ON ops_compliance_events(actor_id,created_at);
CREATE INDEX IF NOT EXISTS ops_compliance_events_by_kind ON ops_compliance_events(kind,created_at);
