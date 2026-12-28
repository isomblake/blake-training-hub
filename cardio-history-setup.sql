-- Cardio history for Blake Training Hub
-- Creates a separate table; does not modify workout sessions, sets, or routines.
-- The app currently uses the public anon client without sign-in.
-- Public clients can read and insert; update/delete are intentionally not granted.

create table public.cardio_sessions (
  id uuid primary key default gen_random_uuid(),
  date date not null default current_date,
  duration_seconds integer not null check (duration_seconds > 0),
  distance_miles numeric(8, 2) not null check (distance_miles > 0),
  average_incline_pct numeric(5, 2) not null check (average_incline_pct >= 0),
  incline_segments jsonb not null default '[]'::jsonb
    check (jsonb_typeof(incline_segments) = 'array'),
  created_at timestamptz not null default now()
);

create index idx_cardio_sessions_date_created
  on public.cardio_sessions (date desc, created_at desc);

alter table public.cardio_sessions enable row level security;

revoke all on table public.cardio_sessions from anon, authenticated;
grant select, insert on table public.cardio_sessions to anon, authenticated;

create policy "Read cardio history"
  on public.cardio_sessions for select
  to anon, authenticated
  using (true);

create policy "Insert cardio sessions"
  on public.cardio_sessions for insert
  to anon, authenticated
  with check (
    duration_seconds > 0
    and distance_miles > 0
    and average_incline_pct >= 0
    and jsonb_typeof(incline_segments) = 'array'
  );
