/*
 * Create a one-off (flexible) event. It works exactly like the Sunday Special: players register and pay,
 * are split into zones, play knockouts, and the zone winners play for gold, silver and bronze.
 *
 *   npm run event:create -- "Independence Cup" "2027-03-06T15:00" --fee 10 --zone-prize 40 --gold 100 --silver 60 --bronze 40 --min 32
 *
 * The time is Ghana time (the same as UTC). Anything you leave out uses the EVENT_... numbers in .env.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const db = require('../src/config/db');
const { createCustomEvent } = require('../src/services/event.service');

const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf('--' + name); return i >= 0 ? Number(args[i + 1]) : undefined; };

(async () => {
  const [title, when] = args;
  if (!title || !when || title.startsWith('--') || when.startsWith('--')) {
    console.log('Usage: npm run event:create -- "Title" "2027-03-06T15:00" [--fee 10] [--zone-size 16] [--zone-prize 40] [--gold 100] [--silver 60] [--bronze 40] [--min 32]');
    process.exit(1);
  }
  const startsAt = new Date(when.endsWith('Z') ? when : when + 'Z');
  if (isNaN(startsAt) || startsAt <= new Date()) { console.log('The date must be in the future, like 2027-03-06T15:00'); process.exit(1); }
  const ev = await createCustomEvent({ title, startsAt, fee: flag('fee'), zoneSize: flag('zone-size'), zonePrize: flag('zone-prize'),
    gold: flag('gold'), silver: flag('silver'), bronze: flag('bronze'), minPlayers: flag('min') });
  console.log('Event created:', JSON.stringify({ id: ev.id, title: ev.title, startsAt: ev.starts_at, fee: ev.fee, minPlayers: ev.min_players }));
  await db.pool.end();
})().catch(err => { console.error(err.message); process.exit(1); });
