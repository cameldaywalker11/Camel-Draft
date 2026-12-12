/*
 * league.js
 * Numbers you can change in .env without touching the code. They are read every time they are needed.
 *
 *   LEAGUE_SIZE=200                   players in each of Division 3, 2 and 1
 *   LEAGUE_PROMOTE=50                 the first N of Division 3 and 2 move up
 *   LEAGUE_RELEGATE=50                the last N of Division 3, 2 and 1 move down
 */
const num = (name, fallback) => {
  const v = process.env[name];
  const n = v === undefined || v === '' ? NaN : Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
};

function leagueConfig() {
  const size = Math.max(1, num('LEAGUE_SIZE', 200));
  const promote = Math.min(size, num('LEAGUE_PROMOTE', 50));
  const relegate = Math.min(size - promote, num('LEAGUE_RELEGATE', 50));
  return { size, promote, relegate };
}

module.exports = { leagueConfig };
