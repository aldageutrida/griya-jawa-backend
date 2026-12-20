-- =====================================================
-- USER MODULE ACCOUNTS
-- Menyimpan satu akun untuk setiap pengguna pada tiap modul
-- =====================================================

CREATE TABLE IF NOT EXISTS public.user_module_accounts_griya (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    module_name text NOT NULL
        REFERENCES public.modules(name)
        ON UPDATE CASCADE
        ON DELETE RESTRICT,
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


-- =====================================================
-- USER LOGIN HISTORY
-- Menyimpan riwayat setiap sesi login akun modul
-- =====================================================

CREATE TABLE IF NOT EXISTS public.user_login_history_griya (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    account_id uuid NOT NULL
        REFERENCES public.user_module_accounts_griya(id)
        ON DELETE RESTRICT,

    session_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),

    login_at timestamptz NOT NULL DEFAULT now(),

    logout_at timestamptz,
    status text NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'logged_out', 'expired', 'revoked')),
    device_info jsonb NOT NULL DEFAULT '{}'::jsonb
        CHECK (jsonb_typeof(device_info) = 'object')
);


-- =====================================================
-- INDEXES: USER MODULE ACCOUNTS
-- =====================================================

CREATE INDEX IF NOT EXISTS user_module_accounts_griya_module_idx
    ON public.user_module_accounts_griya (module_name);


-- =====================================================
-- INDEXES: USER LOGIN HISTORY
-- =====================================================

CREATE INDEX IF NOT EXISTS user_login_history_griya_account_login_idx
    ON public.user_login_history_griya (account_id, login_at DESC);
CREATE INDEX IF NOT EXISTS user_login_history_griya_account_status_idx
    ON public.user_login_history_griya (account_id, status);


-- =====================================================
-- UPDATED AT TRIGGER
-- Menggunakan fungsi set_updated_at()
-- dari migration module_profiles_sessions.sql
-- =====================================================

DROP TRIGGER IF EXISTS user_module_accounts_griya_set_updated_at
ON public.user_module_accounts_griya;

CREATE TRIGGER user_module_accounts_griya_set_updated_at
BEFORE UPDATE ON public.user_module_accounts_griya
FOR EACH ROW
EXECUTE FUNCTION public.set_updated_at();


-- =====================================================
-- ROW LEVEL SECURITY
-- =====================================================

ALTER TABLE public.user_module_accounts_griya
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.user_login_history_griya
ENABLE ROW LEVEL SECURITY;


-- =====================================================
-- TABLE PERMISSIONS
-- =====================================================

REVOKE ALL ON TABLE public.user_module_accounts_griya
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.user_login_history_griya
FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE public.user_module_accounts_griya
TO service_role;

GRANT ALL ON TABLE public.user_login_history_griya
TO service_role;