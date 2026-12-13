-- Optional manager approval before new leads are auto-assigned for follow-up. Off by default.
-- Creates two small tables only. No existing lead, order or assignment is changed.
CREATE TABLE IF NOT EXISTS public.lead_review_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  required BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO public.lead_review_settings (id, required) VALUES (1, FALSE) ON CONFLICT (id) DO NOTHING;
CREATE TABLE IF NOT EXISTS public.lead_approvals (
  lead_id TEXT PRIMARY KEY,
  approved_by_email TEXT NOT NULL,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
