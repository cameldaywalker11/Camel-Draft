/*
 * zones.js
 * Decides, for the players of ONE division already in ranking order, what happens to each of them at the
 * start of next month. The ranking page uses it to colour the table, and the monthly job uses it to move people,
 * so what the player sees is exactly what will happen.
 *
 * DIVISIONS 10 to 4
 *   'top_rank'   among the first `auto_promote_top` (20)           -> moves up
 *   'wins'       has `wins_required` wins in the last 10 matches,
 *                limited to `promote_wins_slots` (50) players        -> moves up
 *   'stay'       the next `stay_slots` (50) players                  -> stays
 *   'eliminated' everybody else                                      -> moves down one division
 *                (Division 10 is the bottom: nobody can drop, so those players just 'stay')
 *
 * DIVISIONS 3, 2 and 1 (ranked leagues of LEAGUE_SIZE players, 200 at the start)
 *   rank 1 to LEAGUE_PROMOTE (50)                -> 'top_rank': moves up (Division 1 is the top, so they stay)
 *   the middle                                   -> 'stay'
 *   the last LEAGUE_RELEGATE (50) places of the league (rank 151 to 200) -> 'eliminated': moves down one division
 *
 * (How many players of Division 4 can move up into Division 3 depends on the free seats there; plan.js handles that.)
 */
function assignZones(players, division, league) {
  if (division.level <= 3 && league) {
    return players.map((r, i) => {
      const rank = i + 1;
      if (division.level > 1 && rank <= league.promote) return 'top_rank';
      if (rank > league.size - league.relegate) return 'eliminated';
      return 'stay';
    });
  }
  const top = division.auto_promote_top || 20;
  const winSlots = division.promote_wins_slots === undefined || division.promote_wins_slots === null ? 50 : division.promote_wins_slots;
  const staySlots = division.stay_slots === undefined || division.stay_slots === null ? 50 : division.stay_slots;
  let winsUsed = 0, stayUsed = 0;
  return players.map((r, i) => {
    if (i < top) return 'top_rank';
    if (division.wins_required && r.wins >= division.wins_required && winsUsed < winSlots) { winsUsed++; return 'wins'; }
    if (stayUsed < staySlots) { stayUsed++; return 'stay'; }
    return division.level >= 10 ? 'stay' : 'eliminated';
  });
}

/** Where the player goes: a division level (same level = stays). */
function destination(level, zone) {
  if (zone === 'top_rank' || zone === 'wins') return Math.max(1, level - 1);
  if (zone === 'eliminated') return Math.min(10, level + 1);
  return level;
}

module.exports = { assignZones, destination };
