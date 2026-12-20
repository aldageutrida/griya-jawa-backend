DROP INDEX IF EXISTS public.device_tokens_fcm_token_uidx;

CREATE UNIQUE INDEX IF NOT EXISTS device_tokens_module_user_fcm_token_uidx
  ON public.device_tokens (module_name, module_user_id, fcm_token);
