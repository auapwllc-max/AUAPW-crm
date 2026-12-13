-- JustCall call and message history received through signed webhooks.
-- Rows are matched to CRM people by the last ten phone digits at read time;
-- no contact, lead or order is created or changed by these tables.
CREATE TABLE IF NOT EXISTS public.justcall_webhook_events (
  request_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS public.justcall_calls (
  call_id TEXT PRIMARY KEY,
  call_sid TEXT,
  direction TEXT,
  contact_number TEXT,
  phone_key TEXT,
  contact_name TEXT,
  line_number TEXT,
  line_name TEXT,
  agent_id TEXT,
  agent_name TEXT,
  agent_email TEXT,
  started_at TIMESTAMPTZ,
  call_type TEXT,
  disposition TEXT,
  notes TEXT,
  recording_url TEXT,
  voicemail_transcription TEXT,
  duration_seconds NUMERIC,
  conversation_seconds NUMERIC,
  ai_summary TEXT,
  ai_sentiment TEXT,
  ai_score NUMERIC,
  transcript JSONB,
  live_state TEXT NOT NULL DEFAULT 'ended' CHECK(live_state IN ('ringing','in_progress','ended')),
  last_event_type TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.justcall_calls ADD COLUMN IF NOT EXISTS conversation_seconds NUMERIC;
CREATE INDEX IF NOT EXISTS justcall_calls_sid_idx ON public.justcall_calls(call_sid);
CREATE INDEX IF NOT EXISTS justcall_calls_phone_idx ON public.justcall_calls(phone_key, started_at DESC);
CREATE INDEX IF NOT EXISTS justcall_calls_live_idx ON public.justcall_calls(live_state, updated_at DESC) WHERE live_state<>'ended';
CREATE INDEX IF NOT EXISTS justcall_calls_agent_idx ON public.justcall_calls(agent_id, started_at DESC);
CREATE TABLE IF NOT EXISTS public.justcall_messages (
  message_key TEXT PRIMARY KEY,
  medium TEXT NOT NULL CHECK(medium IN ('sms','whatsapp')),
  direction TEXT,
  contact_number TEXT,
  phone_key TEXT,
  contact_name TEXT,
  line_number TEXT,
  agent_id TEXT,
  agent_name TEXT,
  body TEXT,
  is_mms BOOLEAN NOT NULL DEFAULT FALSE,
  media_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
  delivery_status TEXT,
  sent_at TIMESTAMPTZ,
  last_event_type TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS justcall_messages_phone_idx ON public.justcall_messages(phone_key, sent_at DESC);

-- Alerts already texted to the owner from the AI line, so a repeat run never texts the same event twice.
CREATE TABLE IF NOT EXISTS public.justcall_alerts_sent (
  alert_key TEXT PRIMARY KEY,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  delivered_at TIMESTAMPTZ
);
ALTER TABLE public.justcall_alerts_sent ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;

-- Email sent by staff from a lead or order screen. Replies are not read; this is a send log.
CREATE TABLE IF NOT EXISTS public.crm_staff_emails (
  id BIGSERIAL PRIMARY KEY,
  to_email TEXT NOT NULL,
  to_key TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  sent_by TEXT NOT NULL,
  provider_id TEXT,
  send_key TEXT,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.crm_staff_emails ADD COLUMN IF NOT EXISTS send_key TEXT;
-- One history row per logical send, so a retry after a lost response is not logged twice.
CREATE UNIQUE INDEX IF NOT EXISTS crm_staff_emails_send_key_idx ON public.crm_staff_emails(send_key);
CREATE INDEX IF NOT EXISTS crm_staff_emails_to_idx ON public.crm_staff_emails(to_key, sent_at DESC);
