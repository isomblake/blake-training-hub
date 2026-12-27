-- Cardio history for Blake Training Hub
-- Run once in Supabase SQL Editor after reviewing.
-- This creates a separate cardio table; it does not modify workout sessions or sets.

create table if not exists public.cardio_sessions (
  id uuid primary key default gen_random_uuid(),
  date date not null default current_date,
  duration_seconds integer not null check (duration_seconds > 0),
  distance_miles numeric(8, 2) not null check (distance_miles > 0),
  average_incline_pct numeric(5, 2) not null check (average_incline_pct >= 0),
  incline_segments jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_cardio_sessions_date_created
  on public.cardio_sessions (date desc, created_at desc);

alter table public.cardio_sessions enable row level security;

drop policy if exists "Allow all" on public.cardio_sessions;
create policy "Allow all"
  on public.cardio_sessions
  for all
  using (true)
  with check (true);

grant select, insert, update, delete on public.cardio_sessions to anon, authenticated;
