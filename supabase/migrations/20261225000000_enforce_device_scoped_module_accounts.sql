ALTER TABLE public.user_module_accounts_griya
  ADD COLUMN IF NOT EXISTS device_id text;

ALTER TABLE public.user_login_history_griya
  ADD COLUMN IF NOT EXISTS device_id text,
  ADD COLUMN IF NOT EXISTS ended_at timestamptz;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'user_login_history_griya'
      AND column_name = 'logout_at'
  ) THEN
    EXECUTE '
      UPDATE public.user_login_history_griya
      SET ended_at = COALESCE(ended_at, logout_at)
    ';
  END IF;
END;
$$;

UPDATE public.user_module_accounts_griya AS accounts
SET device_id = history_devices.device_id
FROM (
  SELECT account_id, min(device_id) AS device_id
  FROM public.user_login_history_griya
  WHERE device_id IS NOT NULL
  GROUP BY account_id
  HAVING count(DISTINCT device_id) = 1
) AS history_devices
WHERE accounts.id = history_devices.account_id
  AND accounts.device_id IS NULL;

UPDATE public.user_login_history_griya AS history
SET device_id = accounts.device_id
FROM public.user_module_accounts_griya AS accounts
WHERE history.account_id = accounts.id
  AND history.device_id IS NULL
  AND accounts.device_id IS NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.user_module_accounts_griya WHERE device_id IS NULL
  ) THEN
    RAISE EXCEPTION
      'Cannot require device_id: resolve module accounts with no unambiguous device assignment first';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.user_login_history_griya AS history
    JOIN public.user_module_accounts_griya AS accounts ON accounts.id = history.account_id
    WHERE history.device_id IS NULL OR history.device_id <> accounts.device_id
  ) THEN
    RAISE EXCEPTION
      'Cannot enforce device-scoped history: resolve missing or mismatched history device_id values first';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.user_module_accounts_griya
    GROUP BY device_id, module_name, module_user_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Cannot enforce device-scoped account identity: resolve duplicate device/module/user accounts first';
  END IF;
END;
$$;

ALTER TABLE public.user_module_accounts_griya
  ALTER COLUMN device_id SET NOT NULL;

ALTER TABLE public.user_login_history_griya
  ALTER COLUMN device_id SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS user_module_accounts_griya_device_module_user_uidx
  ON public.user_module_accounts_griya (device_id, module_name, module_user_id);

CREATE UNIQUE INDEX IF NOT EXISTS user_module_accounts_griya_id_device_uidx
  ON public.user_module_accounts_griya (id, device_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'user_login_history_griya_account_device_fkey'
      AND conrelid = 'public.user_login_history_griya'::regclass
  ) THEN
    ALTER TABLE public.user_login_history_griya
      ADD CONSTRAINT user_login_history_griya_account_device_fkey
      FOREIGN KEY (account_id, device_id)
      REFERENCES public.user_module_accounts_griya (id, device_id)
      ON DELETE RESTRICT;
  END IF;
END;
$$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'user_login_history_griya'
      AND column_name = 'logout_at'
  ) THEN
    ALTER TABLE public.user_login_history_griya DROP COLUMN logout_at;
  END IF;
END;
$$;

ALTER TABLE public.user_module_accounts_griya ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_login_history_griya ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.user_module_accounts_griya
FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.user_login_history_griya
FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.user_module_accounts_griya TO service_role;
GRANT ALL ON TABLE public.user_login_history_griya TO service_role;
