-- FF Big Board — core schema
--
-- Tables
--   profiles       one row per auth user (display name, admin flag)
--   players        the player pool: the seeded big board + user-added players
--   projections    projected PPR points per player per week (week 0 = season baseline)
--   teams          a user's fantasy team + its lineup slot configuration
--   team_players   roster membership
--
-- Run this in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- Then run 0002_seed_players.sql and 0003_seed_projections.sql.

begin;

-- ---------------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------------
create table if not exists profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default '',
  is_admin     boolean not null default false,
  created_at   timestamptz not null default now()
);

-- Auto-create a profile when someone signs up.
create or replace function handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'display_name', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function handle_new_user();

-- Helper used by RLS policies below.
create or replace function is_admin()
returns boolean
language sql
stable
security definer set search_path = public
as $$
  select coalesce((select is_admin from profiles where id = auth.uid()), false);
$$;

-- ---------------------------------------------------------------------------
-- players
-- ---------------------------------------------------------------------------
create table if not exists players (
  id         bigint generated always as identity primary key,
  board_rank int unique,                     -- null for user-added players
  name       text not null,
  pos        text not null check (pos in ('QB','RB','WR','TE','K','DST')),
  team       text not null default 'FA',
  adp        numeric(6,1),                   -- 12-team consensus ADP; null = undrafted
  tag        text check (tag in ('target','fade','inj','handcuff')),
  note       text not null default '',
  cliff      boolean not null default false, -- a tier break follows this player
  pos_rank   int,                            -- rank within position on the board
  bye_week   int check (bye_week between 1 and 18),
  status     text not null default 'ACT' check (status in ('ACT','Q','D','OUT','IR','SUSP')),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists players_pos_idx on players (pos);
create index if not exists players_name_idx on players (lower(name));

-- ---------------------------------------------------------------------------
-- projections — what the lineup optimizer reads
-- ---------------------------------------------------------------------------
-- week 0 is the "season baseline" (points per game). Weeks 1-18 are weekly
-- projections. The optimizer uses the selected week and falls back to week 0
-- when no weekly number exists.
create table if not exists projections (
  player_id  bigint not null references players (id) on delete cascade,
  week       int not null check (week between 0 and 18),
  points     numeric(5,1) not null,
  source     text not null default 'baseline',
  updated_at timestamptz not null default now(),
  primary key (player_id, week)
);

-- ---------------------------------------------------------------------------
-- teams + rosters
-- ---------------------------------------------------------------------------
create table if not exists teams (
  id         bigint generated always as identity primary key,
  owner_id   uuid not null references auth.users (id) on delete cascade,
  name       text not null,
  league     text not null default '',
  -- Starting lineup configuration. FLEX = RB/WR/TE, SUPERFLEX = QB/RB/WR/TE.
  slots      jsonb not null default '{"QB":1,"RB":2,"WR":2,"TE":1,"FLEX":1,"K":1,"DST":1}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists teams_owner_idx on teams (owner_id);

create table if not exists team_players (
  team_id   bigint not null references teams (id) on delete cascade,
  player_id bigint not null references players (id) on delete cascade,
  added_at  timestamptz not null default now(),
  primary key (team_id, player_id)
);

-- ---------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------
alter table profiles     enable row level security;
alter table players      enable row level security;
alter table projections  enable row level security;
alter table teams        enable row level security;
alter table team_players enable row level security;

-- profiles: anyone signed in can read names (for a future league view);
-- you can only edit your own row, and never your own admin flag.
drop policy if exists "profiles: read" on profiles;
drop policy if exists "profiles: update own" on profiles;
drop policy if exists "players: public read" on players;
drop policy if exists "players: insert own" on players;
drop policy if exists "players: update own or admin" on players;
drop policy if exists "players: delete own or admin" on players;
drop policy if exists "projections: public read" on projections;
drop policy if exists "projections: admin write" on projections;
drop policy if exists "teams: owner all" on teams;
drop policy if exists "team_players: owner all" on team_players;

create policy "profiles: read" on profiles for select to authenticated using (true);
create policy "profiles: update own" on profiles for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid() and is_admin = (select p.is_admin from profiles p where p.id = auth.uid()));

-- players: public read (the big board is public). Signed-in users may add
-- players that are missing from the board; only admins or the creator may edit.
create policy "players: public read" on players for select using (true);
create policy "players: insert own" on players for insert to authenticated
  with check (created_by = auth.uid() and board_rank is null);
create policy "players: update own or admin" on players for update to authenticated
  using (created_by = auth.uid() or is_admin())
  with check (created_by = auth.uid() or is_admin());
create policy "players: delete own or admin" on players for delete to authenticated
  using ((created_by = auth.uid() and board_rank is null) or is_admin());

-- projections: public read, admin write.
create policy "projections: public read" on projections for select using (true);
create policy "projections: admin write" on projections for all to authenticated
  using (is_admin()) with check (is_admin());

-- teams: owner only.
create policy "teams: owner all" on teams for all to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- team_players: through team ownership.
create policy "team_players: owner all" on team_players for all to authenticated
  using (exists (select 1 from teams t where t.id = team_id and t.owner_id = auth.uid()))
  with check (exists (select 1 from teams t where t.id = team_id and t.owner_id = auth.uid()));

-- ---------------------------------------------------------------------------
-- Convenience view: a roster with its projection for a given week is easiest
-- to assemble client-side, but this view gives players + baseline in one read.
-- ---------------------------------------------------------------------------
create or replace view v_players_baseline as
  select p.*, pr.points as baseline_points
  from players p
  left join projections pr on pr.player_id = p.id and pr.week = 0;

commit;

-- After running: to make yourself admin (so you can edit projections in the app),
-- sign up in the app first, then run:
--   update profiles set is_admin = true where id = (select id from auth.users where email = 'you@example.com');
