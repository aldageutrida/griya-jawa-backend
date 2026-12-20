CREATE TABLE IF NOT EXISTS public.module_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  module_name text NOT NULL REFERENCES public.modules(name) ON UPDATE CASCADE,
  module_user_id text NOT NULL,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'logged_out', 'expired')),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  expires_at timestamptz,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (module_name, module_user_id)
);

ALTER TABLE public.module_sessions
  DROP CONSTRAINT IF EXISTS module_sessions_module_name_module_user_id_key;

ALTER TABLE public.module_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.module_sessions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.module_sessions TO service_role;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'user_module_accounts_griya'
      AND column_name = 'device_id'
  ) THEN
    ALTER TABLE public.user_module_accounts_griya
      ALTER COLUMN device_id DROP NOT NULL;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.user_module_accounts_griya
    GROUP BY module_name, module_user_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate module accounts exist; resolve them before applying this migration';
  END IF;
END;
$$;

ALTER TABLE public.user_module_accounts_griya
  DROP CONSTRAINT IF EXISTS user_module_accounts_griya_account_status_check;

CREATE UNIQUE INDEX IF NOT EXISTS user_module_accounts_griya_module_user_uidx
  ON public.user_module_accounts_griya (module_name, module_user_id);

CREATE INDEX IF NOT EXISTS module_sessions_user_history_idx
  ON public.module_sessions (module_name, module_user_id, started_at DESC);
