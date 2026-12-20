CREATE TABLE IF NOT EXISTS public.user_module_accounts_griya (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  module_name text NOT NULL REFERENCES public.modules(name) ON UPDATE CASCADE ON DELETE RESTRICT,
  module_user_id text NOT NULL,
  full_name text,
  email text,
  phone text,
  role text,
  profile_photo_url text,
  account_status text NOT NULL DEFAULT 'active',
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (module_name, module_user_id)
);

CREATE TABLE IF NOT EXISTS public.user_login_history_griya (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.user_module_accounts_griya(id) ON DELETE CASCADE,
  session_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  login_at timestamptz NOT NULL DEFAULT now(),
  logout_at timestamptz,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'logged_out', 'expired', 'revoked')),
  device_info jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(device_info) = 'object')
);

CREATE INDEX IF NOT EXISTS user_login_history_griya_account_login_idx
  ON public.user_login_history_griya (account_id, login_at DESC);
CREATE INDEX IF NOT EXISTS user_login_history_griya_account_status_idx
  ON public.user_login_history_griya (account_id, status);

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS user_module_accounts_griya_set_updated_at ON public.user_module_accounts_griya;
CREATE TRIGGER user_module_accounts_griya_set_updated_at
  BEFORE UPDATE ON public.user_module_accounts_griya
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.user_module_accounts_griya ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_login_history_griya ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.user_module_accounts_griya FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.user_login_history_griya FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.user_module_accounts_griya TO service_role;
GRANT ALL ON TABLE public.user_login_history_griya TO service_role;
REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC, anon, authenticated;
