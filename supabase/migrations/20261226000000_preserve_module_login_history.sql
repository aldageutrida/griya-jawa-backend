DO $$
DECLARE
  account_id_attnum smallint;
  constraint_name text;
BEGIN
  SELECT attnum INTO account_id_attnum
  FROM pg_attribute
  WHERE attrelid = 'public.user_login_history_griya'::regclass
    AND attname = 'account_id'
    AND NOT attisdropped;

  FOR constraint_name IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.user_login_history_griya'::regclass
      AND confrelid = 'public.user_module_accounts_griya'::regclass
      AND contype = 'f'
      AND conkey = ARRAY[account_id_attnum]::smallint[]
  LOOP
    EXECUTE format(
      'ALTER TABLE public.user_login_history_griya DROP CONSTRAINT %I',
      constraint_name
    );
  END LOOP;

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
