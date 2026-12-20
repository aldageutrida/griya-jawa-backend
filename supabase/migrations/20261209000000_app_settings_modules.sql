CREATE TABLE IF NOT EXISTS public.app_settings (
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
  is_public boolean NOT NULL DEFAULT true
);

ALTER TABLE public.app_settings
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.app_modules
  ADD COLUMN IF NOT EXISTS is_public boolean NOT NULL DEFAULT true;

ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;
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

DROP TRIGGER IF EXISTS app_settings_set_updated_at ON public.app_settings;
CREATE TRIGGER app_settings_set_updated_at
  BEFORE UPDATE ON public.app_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP POLICY IF EXISTS "Public can read app settings" ON public.app_settings;
CREATE POLICY "Public can read app settings"
  ON public.app_settings FOR SELECT TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "Public can read app modules" ON public.app_modules;
CREATE POLICY "Public can read app modules"
  ON public.app_modules FOR SELECT TO anon, authenticated
  USING (true);

REVOKE ALL ON TABLE public.app_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.app_modules FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.app_settings TO anon, authenticated;
GRANT SELECT ON TABLE public.app_modules TO anon, authenticated;
GRANT ALL ON TABLE public.app_settings TO service_role;
GRANT ALL ON TABLE public.app_modules TO service_role;
REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC, anon, authenticated;
