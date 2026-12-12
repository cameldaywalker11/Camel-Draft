/*
 * bracket.js
 * Builds a knockout (single elimination) for any number of players. Pure code: no database.
 *
 *   16 players -> Round of 16 (8 matches) -> Quarter-final (4) -> Semi-final (2) -> Final (1)
 *   10 players -> the bracket has 16 places, so 6 players get a bye (they go straight to the next round)
 *
 * buildKnockout(players, { bronze }) returns a list of matches. Each match has:
 *   key       '1-0' = round 1, match 0   (the bronze match is 'bronze')
 *   round, slot, label
 *   a, b      the players (phone numbers) known from the start, or null
 *   aSet, bSet  true when we already know who plays in that place (a bye counts as known: nobody)
 *   winNext   { key, side }  where the winner goes
 *   loseNext  { key, side }  where the loser goes (only to the bronze match)
 */
const roundLabel = playersInRound =>
  playersInRound === 2 ? 'Final' : playersInRound === 4 ? 'Semi-final' : playersInRound === 8 ? 'Quarter-final' : `Round of ${playersInRound}`;

function buildKnockout(players, { bronze = false } = {}) {
  const n = players.length;
  if (n < 2) return [];
  let size = 2; while (size < n) size *= 2;
  const rounds = Math.log2(size);
  const byes = size - n;
  const matches = [];
  // round 1
  let next = 0;
  for (let j = 0; j < size / 2; j++) {
    const a = players[next++];
    const b = j < byes ? null : players[next++];
    matches.push({ key: `1-${j}`, round: 1, slot: j, label: roundLabel(size), a, b, aSet: true, bSet: true });
  }
  // later rounds
  for (let r = 2; r <= rounds; r++) {
    const count = size / 2 ** r;
    for (let j = 0; j < count; j++) {
      matches.push({ key: `${r}-${j}`, round: r, slot: j, label: roundLabel(size / 2 ** (r - 1)), a: null, b: null, aSet: false, bSet: false });
    }
  }
  const byKey = Object.fromEntries(matches.map(m => [m.key, m]));
  for (const m of matches) {
    if (m.round < rounds) m.winNext = { key: `${m.round + 1}-${Math.floor(m.slot / 2)}`, side: m.slot % 2 === 0 ? 'a' : 'b' };
  }
  if (bronze && size >= 4) {
    matches.push({ key: 'bronze', round: rounds, slot: 1, label: 'Bronze match', a: null, b: null, aSet: false, bSet: false, bronze: true });
    byKey[`${rounds - 1}-0`].loseNext = { key: 'bronze', side: 'a' };
    byKey[`${rounds - 1}-1`].loseNext = { key: 'bronze', side: 'b' };
  }
  return matches;
}

/** How many players go in each zone: as even as possible, never more than zoneSize. */
function zoneSizes(n, zoneSize) {
  const zones = Math.ceil(n / zoneSize);
  const base = Math.floor(n / zones), extra = n % zones;
  return Array.from({ length: zones }, (_, i) => base + (i < extra ? 1 : 0));
}

module.exports = { buildKnockout, zoneSizes, roundLabel };
