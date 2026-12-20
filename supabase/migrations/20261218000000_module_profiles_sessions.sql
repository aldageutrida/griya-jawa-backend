-- =====================================================
-- MODULES MASTER TABLE
-- Master data seluruh modul Super App Griya Jawa 3
-- =====================================================

CREATE TABLE IF NOT EXISTS public.modules (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    name text NOT NULL UNIQUE,
    display_name text NOT NULL,

    is_active boolean NOT NULL DEFAULT true,

    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);


-- =====================================================
-- UPDATED AT FUNCTION
-- =====================================================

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


-- =====================================================
-- INITIAL MODULE DATA
-- =====================================================

INSERT INTO public.modules (name, display_name)
VALUES
    ('warung_jati', 'Warung Jati'),
    ('kang_jati', 'Kang Jati'),
    ('sejati', 'Sejati'),
    ('aksi_jati', 'Aksi Jati'),
    ('bank_design', 'Bank Design')
ON CONFLICT (name) DO UPDATE
SET
    display_name = EXCLUDED.display_name,
    is_active = true,
    updated_at = now();


-- =====================================================
-- MODULES UPDATED AT TRIGGER
-- =====================================================

DROP TRIGGER IF EXISTS modules_set_updated_at
ON public.modules;

CREATE TRIGGER modules_set_updated_at
BEFORE UPDATE ON public.modules
FOR EACH ROW
EXECUTE FUNCTION public.set_updated_at();


-- =====================================================
-- ROW LEVEL SECURITY
-- =====================================================

ALTER TABLE public.modules ENABLE ROW LEVEL SECURITY;


-- =====================================================
-- TABLE PERMISSIONS
-- =====================================================

REVOKE ALL ON TABLE public.modules
FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE public.modules
TO service_role;

CREATE TABLE IF NOT EXISTS public.module_profiles (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    module_name text NOT NULL REFERENCES public.modules(name) ON UPDATE CASCADE,
    module_user_id text NOT NULL,
    full_name text,
    email text,
    role text,
    profile_data jsonb NOT NULL DEFAULT '{}'::jsonb,
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (module_name, module_user_id)
);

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

CREATE INDEX IF NOT EXISTS module_profiles_user_idx
    ON public.module_profiles (module_user_id);
CREATE INDEX IF NOT EXISTS module_sessions_status_idx
    ON public.module_sessions (module_name, status);

DROP TRIGGER IF EXISTS module_profiles_set_updated_at ON public.module_profiles;
CREATE TRIGGER module_profiles_set_updated_at
    BEFORE UPDATE ON public.module_profiles
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.module_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.module_sessions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.module_profiles FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.module_sessions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.module_profiles TO service_role;
GRANT ALL ON TABLE public.module_sessions TO service_role;