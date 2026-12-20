CREATE TABLE IF NOT EXISTS public.devices (
  device_id text PRIMARY KEY,
  token_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.devices FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.devices TO service_role;

ALTER TABLE public.user_module_accounts_griya
  ADD COLUMN IF NOT EXISTS device_id text,
  ADD COLUMN IF NOT EXISTS last_used_at timestamptz;

ALTER TABLE public.user_login_history_griya
  ADD COLUMN IF NOT EXISTS ended_at timestamptz,
  ADD COLUMN IF NOT EXISTS device_id text,
  ADD COLUMN IF NOT EXISTS device_info jsonb;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'user_login_history_griya'
      AND column_name = 'logout_at'
  ) THEN
    EXECUTE 'UPDATE public.user_login_history_griya SET ended_at = logout_at WHERE ended_at IS NULL';
  END IF;
END $$;

UPDATE public.user_module_accounts_griya
SET last_used_at = COALESCE(last_used_at, last_login_at, updated_at);

ALTER TABLE public.user_module_accounts_griya
  ALTER COLUMN last_used_at SET DEFAULT now();

ALTER TABLE public.user_login_history_griya
  ALTER COLUMN device_info SET DEFAULT '{}'::jsonb,
  ALTER COLUMN device_info SET NOT NULL;

UPDATE public.user_login_history_griya
SET device_info = '{}'::jsonb
WHERE device_info IS NULL;

ALTER TABLE public.user_login_history_griya
  DROP CONSTRAINT IF EXISTS user_login_history_griya_device_info_check;

ALTER TABLE public.user_login_history_griya
  ADD CONSTRAINT user_login_history_griya_device_info_check
  CHECK (jsonb_typeof(device_info) = 'object');

ALTER TABLE public.user_module_accounts_griya
  DROP CONSTRAINT IF EXISTS user_module_accounts_griya_module_name_module_user_id_key;

DROP INDEX IF EXISTS public.user_module_accounts_griya_module_user_uidx;

CREATE UNIQUE INDEX IF NOT EXISTS user_module_accounts_griya_device_module_user_uidx
  ON public.user_module_accounts_griya (device_id, module_name, module_user_id);

CREATE INDEX IF NOT EXISTS user_module_accounts_griya_device_last_used_idx
  ON public.user_module_accounts_griya (device_id, last_used_at DESC);

CREATE INDEX IF NOT EXISTS user_login_history_griya_device_login_idx
  ON public.user_login_history_griya (device_id, login_at DESC);
