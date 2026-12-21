CREATE TABLE IF NOT EXISTS public.app_settings_griya (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.app_modules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  icon_name text NOT NULL,
  route_path text NOT NULL,
  is_active boolean NOT NULL DEFAULT false,
  is_public boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.app_settings_griya
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.app_modules
  ADD COLUMN IF NOT EXISTS is_public boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE public.app_settings_griya ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_modules ENABLE ROW LEVEL SECURITY;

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

DROP TRIGGER IF EXISTS app_settings_griya_set_updated_at ON public.app_settings_griya;
CREATE TRIGGER app_settings_griya_set_updated_at
  BEFORE UPDATE ON public.app_settings_griya
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS app_modules_set_updated_at ON public.app_modules;
CREATE TRIGGER app_modules_set_updated_at
  BEFORE UPDATE ON public.app_modules
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP POLICY IF EXISTS "Public can read app settings griya" ON public.app_settings_griya;
CREATE POLICY "Public can read app settings griya"
  ON public.app_settings_griya FOR SELECT TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "Public can read app modules" ON public.app_modules;
CREATE POLICY "Public can read app modules"
  ON public.app_modules FOR SELECT TO anon, authenticated
  USING (is_active = true AND is_public = true);

REVOKE ALL ON TABLE public.app_settings_griya FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.app_modules FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.app_settings_griya TO anon, authenticated;
GRANT SELECT ON TABLE public.app_modules TO anon, authenticated;
GRANT ALL ON TABLE public.app_settings_griya TO service_role;
GRANT ALL ON TABLE public.app_modules TO service_role;
REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC, anon, authenticated;
