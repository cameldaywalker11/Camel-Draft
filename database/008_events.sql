-- =====================================================================
-- Camel Draft: EVENTS (the Sunday Special and other paid events)
-- Run AFTER 001 to 007 (Supabase: SQL Editor -> New query -> Run). Safe to run more than once.
--
-- Divisions are FREE to play. Money only moves in events.
--
-- THE SUNDAY SPECIAL
--   * Every Sunday at 12:00 noon (Ghana time). Entry fee GHS 5 (taken from the wallet when the player registers).
--   * The registered players are split into ZONES of 16 (160 players = 10 zones). Each zone is a knockout:
--     round of 16 -> quarter-final -> semi-final -> final. The zone winner gets a zone prize (GHS 20) and a zone trophy.
--   * The zone winners then play a knockout for the top places: gold, silver and bronze prizes (GHS 50 / 30 / 20).
--   * The amounts, the fee and the zone size are set in .env and copied into each event when it is created.
--   * If too few players register, the event is cancelled and every entry fee is refunded.
-- Other (flexible) events use the same tables: create them with  npm run event:create
-- =====================================================================

alter table matches drop constraint if exists matches_mode_check;
alter table matches add constraint matches_mode_check check (mode in ('division', 'friendly', 'event'));

-- Zone trophies a player has won (also shown as a trophy row with the zone prize)
alter table players add column if not exists zone_trophies integer not null default 0 check (zone_trophies >= 0);

create table if not exists events (
  id              bigint generated always as identity primary key,
  kind            text not null default 'sunday_special' check (kind in ('sunday_special', 'custom')),
  title           text not null,
  starts_at       timestamptz not null,
  fee             numeric(12,2) not null default 5 check (fee >= 0),
  zone_size       integer not null default 16 check (zone_size >= 2),
  zone_prize      numeric(12,2) not null default 20 check (zone_prize >= 0),
  prize_gold      numeric(12,2) not null default 50 check (prize_gold >= 0),
  prize_silver    numeric(12,2) not null default 30 check (prize_silver >= 0),
  prize_bronze    numeric(12,2) not null default 20 check (prize_bronze >= 0),
  min_players     integer not null default 32 check (min_players >= 2),
  number_of_zones integer,                       -- filled in when the event starts: how many zones of players there are
  players_count   integer,                       -- how many players took part
  status          text not null default 'open' check (status in ('open', 'running', 'finished', 'cancelled')),
  stage           text check (stage in ('zones', 'final')),
  created_at      timestamptz not null default now(),
  started_at      timestamptz,
  finished_at     timestamptz
);
create unique index if not exists events_sunday_once on events (starts_at) where kind = 'sunday_special';
create index if not exists events_status_idx on events (status, starts_at);

create table if not exists event_entries (
  event_id       bigint not null references events (id) on delete cascade,
  phone_number   text   not null references players (phone_number) on delete restrict,
  fee_paid       numeric(12,2) not null default 0,
  zone           integer,                         -- 1, 2, 3 ... set when the event starts
  result         text,                            -- for example 'Zone winner', 'Gold', 'Silver', 'Bronze'
  registered_at  timestamptz not null default now(),
  primary key (event_id, phone_number)
);
create index if not exists event_entries_phone_idx on event_entries (phone_number);

-- One row for every match of the knockouts. Winners (and, for the bronze match, losers) move on by themselves.
create table if not exists event_matches (
  id             bigint generated always as identity primary key,
  event_id       bigint not null references events (id) on delete cascade,
  stage          text not null check (stage in ('zone', 'final', 'bronze')),
  zone           integer,
  round          integer not null,
  slot           integer not null,
  round_label    text not null,                   -- 'Round of 16', 'Quarter-final', 'Semi-final', 'Final' ...
  a_phone        text references players (phone_number),
  b_phone        text references players (phone_number),
  a_set          boolean not null default false,  -- true once we know who plays here (or that nobody comes)
  b_set          boolean not null default false,
  winner_phone   text references players (phone_number),
  loser_phone    text references players (phone_number),
  status         text not null default 'pending' check (status in ('pending', 'ready', 'playing', 'done')),
  attempts       integer not null default 0,      -- how many times the match ended level and was replayed
  ready_at       timestamptz,
  deadline_at    timestamptz,                     -- a player who has not come by then loses
  win_next_id    bigint references event_matches (id),
  win_next_side  text check (win_next_side in ('a', 'b')),
  lose_next_id   bigint references event_matches (id),
  lose_next_side text check (lose_next_side in ('a', 'b')),
  ended_note     text,
  finished_at    timestamptz
);
create index if not exists event_matches_event_idx on event_matches (event_id, stage, status);
create index if not exists event_matches_a_idx on event_matches (a_phone);
create index if not exists event_matches_b_idx on event_matches (b_phone);

alter table events        enable row level security;
alter table event_entries enable row level security;
alter table event_matches enable row level security;
