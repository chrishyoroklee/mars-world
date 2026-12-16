-- Red Foothold: the shared rankings, each pilot's profile, and their run in progress.
--
-- Every browser that plays signs in anonymously, so each row belongs to one auth user.
-- Anonymous users carry the `authenticated` role; a visitor who has not signed in is `anon`.
-- Tables are reached through the Data API, so each one gets explicit grants and row level security.

-- ---------------------------------------------------------------- rankings
-- One best run per pilot on each difficulty. Anyone may read the board; a pilot writes only their own rows.
create table public.scores (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  mode text not null check (mode in ('easy', 'medium', 'hard')),
  callsign text not null check (callsign ~ '^[A-Z0-9 _-]{3,16}$'),
  sols integer not null check (sols between 1 and 500),
  kills integer not null check (kills >= 0),
  built integer not null check (built between 0 and 100000),
  updated_at timestamptz not null default now(),
  primary key (user_id, mode),
  -- The horde grows every night, but a night still has only so many creatures in it:
  -- this keeps made-up tallies within reason.
  constraint scores_kills_plausible check (kills <= 10000 * sols)
);

-- The board is read a difficulty at a time, best first.
create index scores_board_idx on public.scores (mode, sols desc, kills desc);

alter table public.scores enable row level security;

create policy "Anyone can read the rankings"
  on public.scores for select
  to anon, authenticated
  using (true);

create policy "Pilots post their own scores"
  on public.scores for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Pilots update their own scores"
  on public.scores for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select on public.scores to anon, authenticated;
grant insert, update on public.scores to authenticated;

-- ---------------------------------------------------------------- profiles
-- Callsign, personal bests and run count. Private to the pilot.
create table public.profiles (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  callsign text not null check (callsign ~ '^[A-Z0-9 _-]{3,16}$'),
  difficulty text not null default 'medium' check (difficulty in ('easy', 'medium', 'hard')),
  best jsonb not null default '{}'::jsonb check (jsonb_typeof(best) = 'object' and octet_length(best::text) <= 1000),
  runs integer not null default 0 check (runs between 0 and 1000000),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

create policy "Pilots read their own profile"
  on public.profiles for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Pilots create their own profile"
  on public.profiles for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Pilots update their own profile"
  on public.profiles for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select, insert, update on public.profiles to authenticated;

-- ---------------------------------------------------------------- saved runs
-- The run in progress, as the game wrote it. Private to the pilot, and removed when the run ends.
create table public.saves (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data jsonb not null check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 200000),
  updated_at timestamptz not null default now()
);

alter table public.saves enable row level security;

create policy "Pilots read their own saved run"
  on public.saves for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Pilots store their own saved run"
  on public.saves for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Pilots update their own saved run"
  on public.saves for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Pilots remove their own saved run"
  on public.saves for delete
  to authenticated
  using ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.saves to authenticated;
