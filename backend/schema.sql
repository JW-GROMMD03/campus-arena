-- Run this whole file in Supabase -> SQL Editor.
create extension if not exists pgcrypto;

create table if not exists profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text unique not null,
  full_name text not null,
  phone text unique not null,
  university text not null,
  smart_assist boolean not null default false,
  role text not null default 'user' check (role in ('user','admin')),
  status text not null default 'active' check (status in ('active','suspended','disqualified')),
  status_reason text,
  created_at timestamptz not null default now()
);

create table if not exists tournaments (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text,
  format text not null check (format in ('league','groups_knockout','knockout')),
  fee_type text not null default 'free' check (fee_type in ('free','paid')),
  entry_fee numeric not null default 0,
  prize text,
  universities text[] not null default '{}',            -- empty = every university
  smart_assist_filter text not null default 'any' check (smart_assist_filter in ('any','yes','no')),
  registration_opens_at timestamptz not null,
  registration_closes_at timestamptz not null,
  max_players int not null check (max_players between 2 and 64),
  start_date date,
  group_count int not null default 4,
  advance_per_group int not null default 2,
  third_place boolean not null default true,
  status text not null default 'upcoming' check (status in ('upcoming','registration','ongoing','completed','cancelled')),
  created_at timestamptz not null default now()
);

create table if not exists registrations (
  id uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references tournaments(id) on delete cascade,
  user_id uuid references profiles(id) on delete set null,
  whatsapp_username text not null,
  squad_name text not null,
  collective_strength int not null check (collective_strength between 1 and 100000),
  group_name text,
  status text not null default 'active' check (status in ('active','removed','disqualified','replaced')),
  payment_status text not null default 'free' check (payment_status in ('free','pending','paid')),
  created_at timestamptz not null default now(),
  unique (tournament_id, user_id)
);

create table if not exists matches (
  id uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references tournaments(id) on delete cascade,
  stage text not null,               -- league | group | R64 R32 R16 QF SF | third | final
  group_name text,
  round_no int,
  leg int default 1,                 -- 1 = first leg (home), 2 = second leg (reverse)
  bracket_pos int,
  home_reg_id uuid references registrations(id) on delete cascade,
  away_reg_id uuid references registrations(id) on delete cascade,
  scheduled_date date not null,
  slot int default 1,                -- 1st or 2nd match of the day
  status text not null default 'scheduled' check (status in ('scheduled','played','auto_draw','forfeit','bye')),
  home_score int, away_score int,
  stats jsonb not null default '{}'::jsonb,
  winner_reg_id uuid references registrations(id) on delete set null,
  decided_by text,                   -- admin | system | system_strength | forfeit | bye
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists audit_log (
  id bigserial primary key,
  admin_id uuid, admin_name text, action text not null, details jsonb default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_reg_tournament on registrations(tournament_id);
create index if not exists idx_reg_user on registrations(user_id);
create index if not exists idx_match_tournament on matches(tournament_id, stage);
create index if not exists idx_match_date_status on matches(scheduled_date, status);
create index if not exists idx_match_home on matches(home_reg_id);
create index if not exists idx_match_away on matches(away_reg_id);
create index if not exists idx_profiles_status on profiles(status);

-- The API uses the service-role key; lock the tables to everyone else.
alter table profiles enable row level security;
alter table tournaments enable row level security;
alter table registrations enable row level security;
alter table matches enable row level security;
alter table audit_log enable row level security;
