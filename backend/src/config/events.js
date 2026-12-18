/*
 * events.js
 * The numbers for events, read from .env every time they are needed (so you change them in .env and restart).
 * Each event gets a COPY of these numbers when it is created, so a running event never changes under the players.
 *
 *   EVENT_FEE=5                  GHS a player pays to enter the Sunday Special
 *   EVENT_ZONE_SIZE=16           players in each zone
 *   EVENT_ZONE_PRIZE=20          GHS the winner of each zone gets (and a zone trophy)
 *   EVENT_PRIZE_GOLD=50          GHS for 1st, 2nd and 3rd of the final knockout between the zone winners
 *   EVENT_PRIZE_SILVER=30
 *   EVENT_PRIZE_BRONZE=20
 *   EVENT_MIN_PLAYERS=32         fewer players than this: the event is cancelled and everybody is refunded
 *   EVENT_START_HOUR=12          the Sunday Special starts at this hour, Ghana time (Ghana is UTC all year)
 *   EVENT_WAIT_MINUTES=5         how long a player has to come to their match before they lose it
 *   EVENT_MAX_REPLAYS=2          a match that ends level is replayed (colours swapped) this many times, then decided by a coin toss
 */
const num = (name, fallback, { min = 0, integer = false } = {}) => {
  const v = process.env[name];
  let n = v === undefined || v === '' ? NaN : Number(v);
  if (!Number.isFinite(n) || n < min) return fallback;
  if (integer) n = Math.floor(n);
  return Math.round(n * 100) / 100;
};

function eventDefaults() {
  return {
    fee: num('EVENT_FEE', 5),
    zoneSize: num('EVENT_ZONE_SIZE', 16, { min: 2, integer: true }),
    zonePrize: num('EVENT_ZONE_PRIZE', 20),
    gold: num('EVENT_PRIZE_GOLD', 50),
    silver: num('EVENT_PRIZE_SILVER', 30),
    bronze: num('EVENT_PRIZE_BRONZE', 20),
    minPlayers: num('EVENT_MIN_PLAYERS', 1, { min: 1, integer: true }),
    startHour: num('EVENT_START_HOUR', 12, { integer: true })
  };
}
// EVENT_ENGINE_FILL=true: empty places of the bracket are filled by Camel Engine entrants (computers, always shown as such).
// Players must accept a notice about it when they register. EVENT_ENGINE_SIM_MS: thinking time per move when two engines play each other.
const engineFill = () => String(process.env.EVENT_ENGINE_FILL || 'true').toLowerCase() !== 'false';
const engineSimMs = () => num('EVENT_ENGINE_SIM_MS', 80, { min: 10 });
const waitMs = () => num('EVENT_WAIT_MINUTES', 5, { min: 0.05 }) * 60 * 1000;
const maxReplays = () => num('EVENT_MAX_REPLAYS', 2, { integer: true });

module.exports = { eventDefaults, waitMs, maxReplays, engineFill, engineSimMs };
