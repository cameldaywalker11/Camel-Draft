/*
 * match.service.js
 * Saves a finished match and works out the RANKING of the players in each division.
 *
 * HOW THE RANKING WORKS (the same idea for a player who played 3 matches and one who played 300)
 *   Only the player's LAST 10 DIVISION MATCHES in their current division are looked at.
 *   Score = (wins + 2.5) / (matches + 5)
 *   This is the win rate where every player starts with 5 "pretend" matches at 50%.
 *   It stops a player with one lucky win (1 of 1) beating a player with 8 wins in 10, and it does not
 *   punish a player for playing few matches (their score just stays closer to 50% until they play more).
 *   Examples:  10 wins of 10 = 0.83   8 of 10 = 0.70   3 of 3 = 0.69   1 of 1 = 0.58   5 of 10 = 0.50   0 of 10 = 0.17
 *   If two players have the same score, the one with the LOWER average time per move ranks higher,
 *   then the one with more matches, then the one who joined first.
 *   Friendly (1v1) matches never count. A draw counts as a match played, but not as a win.
 */
const db = require('../config/db');
const { publicPlayer } = require('../utils/validate');

/** game = { mode, division, blue, yellow (phones), startedAt, blueMoves, yellowMoves, blueThinkMs, yellowThinkMs, moveCount } */
async function recordResult(game, winnerColor, endReason, endText) {
  const winnerPhone = winnerColor === 'b' ? game.blue : winnerColor === 'y' ? game.yellow : null;   // null = a draw
  const { rows } = await db.query(
    `insert into matches (mode, division, blue_phone, yellow_phone, winner_phone, end_reason, end_text, move_count,
                          blue_moves, yellow_moves, blue_think_ms, yellow_think_ms, started_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
    [game.mode, game.mode === 'division' ? game.division : null, game.blue, game.yellow, winnerPhone, endReason, endText,
     game.moveCount, game.blueMoves, game.yellowMoves, Math.round(game.blueThinkMs), Math.round(game.yellowThinkMs), new Date(game.startedAt)]
  );
  return rows[0].id;
}

// Every player with at least one match in their current division, ranked inside their division.
// $1 = a division level, or NULL for all divisions.
const RANKING_SQL = `
  with per as (
    select p.phone_number as phone, p.division,
           coalesce(d.matches_required, 10) as window_size,
           (m.winner_phone = p.phone_number) as won,
           case when p.phone_number = m.blue_phone then m.blue_moves    else m.yellow_moves    end as moves,
           case when p.phone_number = m.blue_phone then m.blue_think_ms else m.yellow_think_ms end as think_ms,
           row_number() over (partition by p.phone_number order by m.ended_at desc, m.id desc) as rn
      from players p
      join divisions d on d.level = p.division
      join matches m on m.mode = 'division' and m.division = p.division and p.phone_number in (m.blue_phone, m.yellow_phone)
     where ($1::int is null or p.division = $1::int)
  ),
  rl as (
    select phone, division,
           count(*)::int                      as played,
           (count(*) filter (where won))::int as wins,
           sum(moves)::bigint                 as moves,
           sum(think_ms)::bigint              as think_ms
      from per where rn <= window_size
     group by phone, division
  ),
  agg as (
    -- Players with matches, plus the system players (who always appear in their ranking, even with no matches yet)
    select r.phone, r.division, r.played, r.wins, r.moves, r.think_ms from rl r
    union all
    select p.phone_number, p.division, 0, 0, 0::bigint, 0::bigint
      from players p
     where p.is_system and not p.is_engine and ($1::int is null or p.division = $1::int)
       and not exists (select 1 from rl r where r.phone = p.phone_number)
  ),
  eff as (
    -- A system player's last-10 window is filled up with its starting record until it has played 10 real matches.
    select a.phone, a.division, a.moves, a.think_ms, pl.created_at, pl.phone_number,
           case when pl.is_system then greatest(a.played, coalesce(pl.seed_played, 0)) else a.played end as played,
           case when pl.is_system and coalesce(pl.seed_played, 0) > a.played
                then a.wins + round((pl.seed_played - a.played) * pl.seed_wins::numeric / pl.seed_played)::int
                else a.wins end as wins
      from agg a join players pl on pl.phone_number = a.phone
  )
  select row_number() over (
           partition by a.division
           order by (a.wins + 2.5) / (a.played + 5.0) desc,
                    (a.think_ms::numeric / nullif(a.moves, 0)) asc nulls last,
                    a.played desc, a.created_at asc, a.phone_number) as rank,
         a.phone, a.played, a.wins,
         round((a.wins + 2.5) / (a.played + 5.0), 4) as score,
         case when a.moves > 0 then round(a.think_ms::numeric / a.moves / 1000, 2) end as avg_seconds,
         pl.*
    from eff a join players pl on pl.phone_number = a.phone
   order by pl.division desc, rank`;

/** Runs the ranking query with any object that has .query (the pool, or a transaction client). */
async function queryRanking(runner, level = null) {
  const { rows } = await runner.query(RANKING_SQL, [level]);
  return rows;
}

/**
 * The ranked list of one division, 1st to last. System players (is_system) are shown in the list like anybody else,
 * but they are not part of the monthly plan: the zone of a real player comes from the plan made WITHOUT them,
 * so they never take a promotion place or a medal.
 */
async function leaderboard(level, limit = 100) {
  const { planMonth } = require('./plan');                 // loaded here because plan.js uses this file
  const { byDivision } = await planMonth(db);
  const zoneOf = new Map((byDivision.get(level) || []).map(p => [p.row.phone, p.zone]));
  const rows = await queryRanking(db, level);
  return rows.slice(0, limit).map(r => ({
    rank: Number(r.rank), ...publicPlayer(r), wins: r.wins, played: r.played,
    zone: r.is_system ? 'stay' : zoneOf.get(r.phone),
    avgMoveSeconds: r.avg_seconds === null ? null : Number(r.avg_seconds)
  }));
}

/** Where one player stands in their own division. rank is null until they have played a match there. */
async function myStanding(phone, level) {
  const { planMonth } = require('./plan');
  const { byDivision } = await planMonth(db);
  const list = byDivision.get(level) || [];
  const mine = list.find(p => p.row.phone === phone);
  const total = (await queryRanking(db, level)).length;    // everybody ranked in the division, system players included
  return { division: level, rank: mine ? Number(mine.row.rank) : null, zone: mine ? mine.zone : null, total,
           played: mine ? mine.row.played : 0, wins: mine ? mine.row.wins : 0 };
}

/** The top 3 of every division (for the "Top of every division" strip on the leaderboard page). */
async function tops(perDivision = 3) {
  const rows = await queryRanking(db, null);
  const out = new Map();
  for (const r of rows) {
    const list = out.get(r.division) || [];
    if (list.length < perDivision) { list.push({ rank: Number(r.rank), ...publicPlayer(r), wins: r.wins, played: r.played }); out.set(r.division, list); }
  }
  return [10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map(level => ({ division: level, players: out.get(level) || [] }));
}

module.exports = { recordResult, queryRanking, leaderboard, myStanding, tops };
