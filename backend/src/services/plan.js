/*
 * plan.js
 * Works out the whole month for everybody at once, from the ranking as it is now. The monthly job applies
 * the plan, and the ranking page shows it, so both always agree.
 *
 * Why everybody at once: Division 3 holds LEAGUE_SIZE (200) players. Its free seats at the start of next month
 * (seats left by players who move up or down, plus the players arriving from Division 2) are the only seats
 * Division 4 players can move up into. If more Division 4 players qualify than there are seats, the best ranked
 * ones go up and the others stay.
 */
const { queryRanking } = require('./match.service');
const { assignZones, destination } = require('./zones');
const { leagueConfig } = require('../config/league');

async function planMonth(runner) {
  const league = leagueConfig();
  const { rows: divisions } = await runner.query(
    'select level, wins_required, auto_promote_top, promote_wins_slots, stay_slots from divisions order by level');
  const ranking = await queryRanking(runner, null);
  const { rows: counts } = await runner.query('select division, count(*)::int as n from players where email_verified group by division');
  const total = Object.fromEntries(counts.map(c => [c.division, c.n]));

  const byDivision = new Map();                 // level -> [{ row, zone, to }] in rank order
  for (const d of divisions) {
    const players = ranking.filter(r => r.division === d.level && !r.is_system);   // system players never move, win medals or take a place
    const zones = assignZones(players, d, league);
    byDivision.set(d.level, players.map((row, i) => ({ row, zone: zones[i], to: destination(d.level, zones[i]) })));
  }

  // Division 3 seats
  const d3 = byDivision.get(3) || [], d2 = byDivision.get(2) || [], d4 = byDivision.get(4) || [];
  const leaving3 = d3.filter(p => p.to !== 3).length;
  const arriving3 = d2.filter(p => p.to === 3).length;
  const seats = Math.max(0, league.size - ((total[3] || 0) - leaving3 + arriving3));
  let used = 0;
  for (const p of d4) {
    if (p.to === 3) { if (used < seats) used++; else { p.zone = 'stay'; p.to = 4; } }
  }
  return { divisions, league, byDivision, seats };
}

module.exports = { planMonth };
