create table if not exists public.login_history (
    id bigint generated always as identity primary key,
    user_id text not null,
    logged_in_at timestamptz not null default now(),
    ip_address text,
    user_agent text
);

create index if not exists login_history_user_logged_in_at_idx
    on public.login_history (user_id, logged_in_at desc);

alter table public.login_history enable row level security;
