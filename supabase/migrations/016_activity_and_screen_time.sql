-- VitalMind's own on-phone tracking (Android): built-in pedometer and
-- digital-wellbeing (screen time) data. See lib/health/phone-health.ts and
-- lib/health/wellbeing.ts.
ALTER TABLE public.health_metrics
  ADD COLUMN IF NOT EXISTS active_minutes   int,
  -- 'phone' = VitalMind's own step counter, 'health' = Health Connect / Apple Health, null = typed in
  ADD COLUMN IF NOT EXISTS step_source      text,
  -- 24 hourly step totals (local time)
  ADD COLUMN IF NOT EXISTS hourly_steps     jsonb,
  ADD COLUMN IF NOT EXISTS screen_time_min  int,
  ADD COLUMN IF NOT EXISTS unlocks          int,
  ADD COLUMN IF NOT EXISTS pickups          int,
  -- screen-on minutes between 23:00 and 05:00
  ADD COLUMN IF NOT EXISTS night_screen_min int,
  -- first phone use after 04:00, minutes after midnight
  ADD COLUMN IF NOT EXISTS first_use_min    int,
  -- { apps: [{ label, category, min, launches }], categories: { social: min, ... } }
  ADD COLUMN IF NOT EXISTS app_usage        jsonb;
