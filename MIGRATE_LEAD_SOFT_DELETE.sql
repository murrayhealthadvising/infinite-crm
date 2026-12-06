-- Infinite CRM — Soft delete for leads
--
-- Before: clicking Delete on a lead ran a hard DELETE on the row and every
-- activity/reminder linked to it. One misclick, permanent loss, no undo
-- past Supabase's 7-day PITR window.
--
-- After: Delete sets `deleted_at = now()`. The lead disappears from every
-- normal query (Leads list, Pipeline, Warm Bucket, Dashboard counts, worker
-- enroll scans) because they all filter `deleted_at IS NULL`. A dedicated
-- "Trash" section lets admins restore a lead within 30 days. A scheduled
-- cleanup job (not included here — build later if you want) can permanently
-- delete rows older than 30 days.
--
-- Safe to re-run.

ALTER TABLE public.leads
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

-- Partial index so queries filtering out deleted leads stay fast even with
-- millions of rows. "WHERE deleted_at IS NULL" is the hot path.
CREATE INDEX IF NOT EXISTS leads_not_deleted_idx
  ON public.leads (user_id, created_at DESC)
  WHERE deleted_at IS NULL;

-- And an index for the trash view (admin-only, rare query but we want the
-- recent-first sort fast).
CREATE INDEX IF NOT EXISTS leads_deleted_idx
  ON public.leads (deleted_at DESC)
  WHERE deleted_at IS NOT NULL;

-- Verify
SELECT COUNT(*) FILTER (WHERE deleted_at IS NULL)     AS active,
       COUNT(*) FILTER (WHERE deleted_at IS NOT NULL) AS trashed,
       COUNT(*)                                        AS total
  FROM public.leads;
