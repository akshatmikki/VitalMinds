-- Background sync from the Android app while it's closed (BackgroundSync.java
-- → /api/device-sync). Each phone gets its own revocable token; only a
-- SHA-256 hash is stored. No RLS policies: only the server (service role)
-- reads or writes this table.
CREATE TABLE IF NOT EXISTS public.device_sync_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid REFERENCES public.profiles(id) ON DELETE CASCADE NOT NULL,
  token_hash   text NOT NULL UNIQUE,
  created_at   timestamptz DEFAULT now(),
  last_used_at timestamptz
);
ALTER TABLE public.device_sync_tokens ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS device_sync_tokens_user_idx ON public.device_sync_tokens(user_id);

-- Minutes per activity detected by the phone's motion sensors
-- (Activity Recognition): { walking, running, cycling, vehicle }.
ALTER TABLE public.health_metrics
  ADD COLUMN IF NOT EXISTS activity_minutes jsonb;
