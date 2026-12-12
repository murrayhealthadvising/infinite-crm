-- Infinite CRM — "no specific time" reminders
--
-- Reminders are now day-only by default (they show as check-off tasks at the
-- top of each day on the Today calendar). Only reminders you deliberately
-- give a time ("Call Sarah at 9:00am") go on the hour grid.
--
-- all_day = true   → task strip at the top of the day (no time)
-- all_day = false  → placed on the hour grid at its time
-- all_day = NULL   → older rows; the app decides: auto retention reminders
--                    and anything saved at the old 10:00 "day" anchor are
--                    treated as day-only, everything else as timed.
--
-- Safe to re-run.

ALTER TABLE public.lead_reminders
  ADD COLUMN IF NOT EXISTS all_day BOOLEAN;

-- Auto-generated retention / birthday / ACA reminders are always day-only.
UPDATE public.lead_reminders
   SET all_day = TRUE
 WHERE all_day IS NULL
   AND note ~ '^\[(R[+-]?[0-9]+|BDAY|ACA-PAY)\]';

SELECT COUNT(*) FILTER (WHERE all_day IS TRUE)  AS day_only,
       COUNT(*) FILTER (WHERE all_day IS FALSE) AS timed,
       COUNT(*) FILTER (WHERE all_day IS NULL)  AS legacy_auto,
       COUNT(*)                                  AS total
  FROM public.lead_reminders;
