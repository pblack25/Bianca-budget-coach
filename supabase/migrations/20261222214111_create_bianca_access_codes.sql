create table public.access_codes (
  code text primary key,
  tier text not null check (tier in ('basic','pro')),
  active boolean not null default true,
  messages_used integer not null default 0 check (messages_used >= 0),
  messages_limit integer not null check (messages_limit > 0),
  reset_date date not null,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  check (char_length(code) between 12 and 128)
);
alter table public.access_codes enable row level security;
revoke all on public.access_codes from anon, authenticated;
grant select, insert, update on public.access_codes to service_role;
