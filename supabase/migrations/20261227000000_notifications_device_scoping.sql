ALTER TABLE public.device_tokens
  ADD COLUMN IF NOT EXISTS device_id text;

UPDATE public.device_tokens AS tokens
SET device_id = matching_accounts.device_id
FROM (
  SELECT module_name, module_user_id, min(device_id) AS device_id
  FROM public.user_module_accounts_griya
  GROUP BY module_name, module_user_id
  HAVING count(*) = 1 AND min(device_id) IS NOT NULL
) AS matching_accounts
WHERE tokens.module_name = matching_accounts.module_name
  AND tokens.module_user_id = matching_accounts.module_user_id
  AND tokens.device_id IS NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.device_tokens
    WHERE device_id IS NULL
  ) THEN
    RAISE EXCEPTION
      'Cannot require device_id on device_tokens: resolve tokens without an unambiguous device assignment first';
  END IF;
END;
$$;

DROP INDEX IF EXISTS public.device_tokens_fcm_token_uidx;
DROP INDEX IF EXISTS public.device_tokens_module_user_fcm_token_uidx;

ALTER TABLE public.device_tokens
  ALTER COLUMN device_id SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS device_tokens_module_user_device_fcm_token_uidx
  ON public.device_tokens (module_name, module_user_id, device_id, fcm_token);

CREATE INDEX IF NOT EXISTS device_tokens_device_idx
  ON public.device_tokens (device_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'device_tokens_device_id_fkey'
      AND conrelid = 'public.device_tokens'::regclass
  ) THEN
    ALTER TABLE public.device_tokens
      ADD CONSTRAINT device_tokens_device_id_fkey
      FOREIGN KEY (device_id)
      REFERENCES public.devices(device_id)
      ON DELETE CASCADE;
  END IF;
END;
$$;

ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS device_id text;
