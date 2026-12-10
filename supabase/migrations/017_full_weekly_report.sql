-- Full weekly report: day-by-day data, week-over-week stats, habits, emotions,
-- wellbeing analysis and AI recommendations (see lib/reports/weekly.ts).
-- Reports can now be regenerated, so track when they were last refreshed.
ALTER TABLE public.weekly_reports
  ADD COLUMN IF NOT EXISTS details    jsonb,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();
