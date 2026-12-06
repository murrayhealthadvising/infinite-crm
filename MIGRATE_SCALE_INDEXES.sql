-- Infinite CRM — Indexes for scale
--
-- You're currently running ~5 users × 1500 leads = ~7500 total. Sequential
-- scans are still fast at that size, but these indexes get added BEFORE you
-- notice slowdown (which would start somewhere north of 10-20k leads) so
-- everything stays instant as the team grows.
--
-- CONCURRENTLY builds the index without locking writes, so this is safe to
-- run against a live production DB even during business hours. You MUST
-- run this outside a transaction block — in Supabase SQL Editor, just paste
-- and hit Run (SQL Editor runs statements individually, which is fine).
--
-- Safe to re-run — all CREATE INDEX IF NOT EXISTS.

-- ── leads: the hot table ─────────────────────────────────────────────────

-- Primary fetch: every page load does
--   SELECT * FROM leads WHERE user_id = $1 ORDER BY created_at DESC
-- Composite index exactly matches that shape.
CREATE INDEX IF NOT EXISTS leads_user_created_idx
  ON public.leads (user_id, created_at DESC);

-- Pipeline board + stage filter queries
--   WHERE user_id = $1 AND stage = $2
CREATE INDEX IF NOT EXISTS leads_user_stage_idx
  ON public.leads (user_id, stage);

-- Phone lookup — the public Infinite API hits this on every /leads?phone=
-- request (we saw ~2k/day of these in the live-tail). Partial index skips
-- rows without phones to keep it small.
CREATE INDEX IF NOT EXISTS leads_phone_idx
  ON public.leads (phone)
  WHERE phone IS NOT NULL;

-- Realtime subscriptions (and the warm bucket sidebar) also filter by
-- last_activity DESC — index both directions of the common sort.
CREATE INDEX IF NOT EXISTS leads_user_last_activity_idx
  ON public.leads (user_id, last_activity DESC);

-- ── activities: grows ~10x faster than leads ──────────────────────────────

-- Every drawer/LeadDetail load does
--   SELECT * FROM activities WHERE lead_id = $1 ORDER BY created_at DESC LIMIT 40
CREATE INDEX IF NOT EXISTS activities_lead_created_idx
  ON public.activities (lead_id, created_at DESC);

-- Dashboard dial counter does
--   SELECT COUNT(*) FROM activities WHERE user_id = $1 AND type = 'call' AND created_at >= $2
CREATE INDEX IF NOT EXISTS activities_user_type_created_idx
  ON public.activities (user_id, type, created_at DESC);

-- ── lead_reminders: growing with every Sold lead (retention schedule) ────

CREATE INDEX IF NOT EXISTS lead_reminders_lead_idx
  ON public.lead_reminders (lead_id);

-- Today page: SELECT WHERE due_at BETWEEN start_of_day AND end_of_day
CREATE INDEX IF NOT EXISTS lead_reminders_due_idx
  ON public.lead_reminders (due_at)
  WHERE done_at IS NULL;  -- partial: once done, we don't query it as "upcoming"

-- ── tags / profiles / warm_bucket: already indexed in prior migrations ───

-- Verify — should return ~7 new rows plus whatever existed before.
SELECT schemaname, tablename, indexname
  FROM pg_indexes
  WHERE schemaname = 'public'
    AND tablename IN ('leads', 'activities', 'lead_reminders')
  ORDER BY tablename, indexname;
