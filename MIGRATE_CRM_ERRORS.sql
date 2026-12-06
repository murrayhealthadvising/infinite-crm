-- Infinite CRM — In-app error reporting
--
-- ErrorBoundary catches React crashes but previously only logged to the
-- browser console — invisible to you unless an agent screenshotted DevTools.
-- This table receives those errors so you can see crashes across your whole
-- team from one place.
--
-- Non-critical failures also write here (e.g. a Supabase mutation that
-- returned an error but the UI handled gracefully) — the client decides
-- what's worth capturing.
--
-- Safe to re-run.

CREATE TABLE IF NOT EXISTS public.crm_errors (
  id          BIGSERIAL PRIMARY KEY,
  user_id     UUID,                              -- nullable — some errors fire before auth
  email       TEXT,                              -- denormalized so admins don't have to join
  url         TEXT,                              -- page the agent was on
  user_agent  TEXT,                              -- browser/OS for repro
  message     TEXT NOT NULL,
  stack       TEXT,                              -- JS stack trace
  component_stack TEXT,                          -- React component stack (ErrorBoundary only)
  context     JSONB,                             -- optional free-form: leadId, action, etc.
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Fast "show me the last N errors" query for the admin view.
CREATE INDEX IF NOT EXISTS crm_errors_created_idx
  ON public.crm_errors (created_at DESC);

CREATE INDEX IF NOT EXISTS crm_errors_user_idx
  ON public.crm_errors (user_id, created_at DESC);

-- RLS: anyone authenticated can INSERT their own errors; only admins can SELECT.
-- This keeps the signal flowing (agents can't silently fail to report) while
-- preventing anyone from snooping on teammates' crashes.
ALTER TABLE public.crm_errors ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS crm_errors_insert ON public.crm_errors;
CREATE POLICY crm_errors_insert ON public.crm_errors FOR INSERT TO authenticated
  WITH CHECK (true);  -- anyone can log an error; we don't want to block signal

DROP POLICY IF EXISTS crm_errors_select_admin ON public.crm_errors;
CREATE POLICY crm_errors_select_admin ON public.crm_errors FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE user_id = auth.uid() AND role = 'admin'
    )
  );

-- Verify
SELECT 'crm_errors ready' AS status, COUNT(*) AS existing_errors FROM public.crm_errors;
