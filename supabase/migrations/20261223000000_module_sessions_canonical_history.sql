ALTER TABLE public.module_sessions
  DROP CONSTRAINT IF EXISTS module_sessions_module_name_module_user_id_key;

ALTER TABLE public.module_sessions
  ADD COLUMN IF NOT EXISTS session_id uuid,
  ADD COLUMN IF NOT EXISTS device_info jsonb NOT NULL DEFAULT '{}'::jsonb;

UPDATE public.module_sessions
SET session_id = gen_random_uuid()
WHERE session_id IS NULL;

ALTER TABLE public.module_sessions
  ALTER COLUMN session_id SET DEFAULT gen_random_uuid(),
  ALTER COLUMN session_id SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS module_sessions_session_id_uidx
  ON public.module_sessions (session_id);

ALTER TABLE public.module_sessions
  DROP CONSTRAINT IF EXISTS module_sessions_status_check,
  DROP CONSTRAINT IF EXISTS module_sessions_device_info_check;

ALTER TABLE public.module_sessions
  ADD CONSTRAINT module_sessions_status_check
    CHECK (status IN ('active', 'logged_out', 'expired', 'revoked')),
  ADD CONSTRAINT module_sessions_device_info_check
    CHECK (jsonb_typeof(device_info) = 'object');

CREATE INDEX IF NOT EXISTS module_sessions_user_history_idx
  ON public.module_sessions (module_name, module_user_id, started_at DESC);

DO $$
DECLARE
  ended_at_expression text;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'user_login_history_griya'
      AND column_name = 'logout_at'
  ) AND EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'user_login_history_griya'
      AND column_name = 'ended_at'
  ) THEN
    ended_at_expression := 'COALESCE(history.logout_at, history.ended_at)';
  ELSIF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'user_login_history_griya'
      AND column_name = 'logout_at'
  ) THEN
    ended_at_expression := 'history.logout_at';
  ELSIF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'user_login_history_griya'
      AND column_name = 'ended_at'
  ) THEN
    ended_at_expression := 'history.ended_at';
  ELSE
    RAISE EXCEPTION 'user_login_history_griya must have logout_at or ended_at';
  END IF;

  EXECUTE format(
    'INSERT INTO public.module_sessions (
       module_name, module_user_id, session_id, status, started_at,
       ended_at, expires_at, last_seen_at, device_info
     )
     SELECT
       accounts.module_name,
       accounts.module_user_id,
       history.session_id,
       history.status,
       history.login_at,
       %1$s,
       NULL,
       COALESCE(%1$s, history.login_at),
       history.device_info
     FROM public.user_login_history_griya AS history
     JOIN public.user_module_accounts_griya AS accounts
       ON accounts.id = history.account_id
     ON CONFLICT (session_id) DO NOTHING',
    ended_at_expression
  );
END;
$$;
