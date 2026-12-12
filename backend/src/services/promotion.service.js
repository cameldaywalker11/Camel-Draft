/*
 * promotion.service.js
 * Once a month, at the start of the month, for every division (see zones.js for the exact rules):
 *   - the 1st, 2nd and 3rd of the month that just ended get a gold, silver or bronze MEDAL;
 *   - Divisions 10 to 4: the top 20, then the next players with enough wins (up to 50), move UP; the next 50 stay;
 *     everybody else is "eliminated" and moves DOWN one division.
 *   - Divisions 3, 2, 1 are leagues of LEAGUE_SIZE players: the first 50 of Division 3 and 2 move up, the last 50 of each league move down.
 *   - Divisions are free play: medals are trophies only, no money.
 * Everything is worked out from a snapshot taken BEFORE anyone moves, so nobody moves two divisions in one run.
 * The numbers live in the divisions table. The month is the UTC month (Ghana time is the same as UTC).
 */
const db = require('../config/db');
const { planMonth } = require('./plan');

const monthOf = date => date.toISOString().slice(0, 7);                  // "2027-01"
const MEDALS = ['Gold', 'Silver', 'Bronze'];

/** "2027-01" -> "December 2026" (the month that just ended). A manual run "2026-12-manual-..." -> "December 2026". */
function medalMonthName(runMonth) {
  let y = Number(runMonth.slice(0, 4)), m = Number(runMonth.slice(5, 7));
  if (runMonth.length === 7) { m -= 1; if (m === 0) { m = 12; y -= 1; } }
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** Works out and applies the result of one month. Does nothing if that month already ran. */
async function runPromotion(month) {
  return db.withTransaction(async client => {
    await client.query('select pg_advisory_xact_lock(7001)');            // only one run at a time, even with several servers
    const done = await client.query('select 1 from promotion_runs where run_month = $1', [month]);
    if (done.rowCount) return { ran: false, month };

    const { divisions, byDivision } = await planMonth(client);           // everybody, from the snapshot
    const moves = [], medals = [];
    const summary = {};
    const monthName = medalMonthName(month);
    for (const d of divisions) {
      const list = byDivision.get(d.level) || [];
      const s = summary[d.level] = { up: 0, stay: 0, down: 0, medals: Math.min(3, list.length) };
      list.forEach(({ row: r, zone, to }, i) => {
        if (i < 3) medals.push({ phone: r.phone, name: `Division ${d.level} ${MEDALS[i]} Medal \u2013 ${monthName}`, key: `${month}-d${d.level}-${i + 1}` });
        if (to === d.level) { s.stay++; return; }
        s[to < d.level ? 'up' : 'down']++;
        moves.push({ phone: r.phone, from: d.level, to, reason: zone, rank: Number(r.rank), wins: r.wins, played: r.played });
      });
    }

    if (medals.length) {
      await client.query(
        `insert into trophies (phone_number, trophy_name, amount, medal_key)
         select unnest($1::text[]), unnest($2::text[]), 0, unnest($3::text[])
         on conflict (medal_key) where medal_key is not null do nothing`,
        [medals.map(m => m.phone), medals.map(m => m.name), medals.map(m => m.key)]);
    }
    if (moves.length) {
      const col = k => moves.map(m => m[k]);
      await client.query(
        `update players p set division = x.to_div
           from (select unnest($1::text[]) as phone, unnest($2::int[]) as to_div) x
          where p.phone_number = x.phone`, [col('phone'), col('to')]);
      await client.query(
        `insert into promotions (run_month, phone_number, from_division, to_division, reason, rank_in_division, wins, played)
         select $1, unnest($2::text[]), unnest($3::int[]), unnest($4::int[]), unnest($5::text[]), unnest($6::int[]), unnest($7::int[]), unnest($8::int[])`,
        [month, col('phone'), col('from'), col('to'), col('reason'), col('rank'), col('wins'), col('played')]);
    }
    await client.query('insert into promotion_runs (run_month, promoted_count) values ($1, $2)', [month, moves.length]);
    return { ran: true, month, moved: moves.length, medals: medals.length, byDivision: summary };
  });
}

/**
 * Looks at the calendar. The very first time (no record at all) it only writes a starting record, so
 * installing the game in the middle of a month does not promote anyone. After that, the first check
 * in a new month runs the promotion (even if the server was switched off at midnight on the 1st).
 */
async function checkSchedule(now = new Date()) {
  const month = monthOf(now);
  const { rows: [last] } = await db.query(`select max(run_month) as m from promotion_runs where run_month ~ '^[0-9]{4}-[0-9]{2}$'`);
  if (!last.m) {
    await db.query('insert into promotion_runs (run_month, promoted_count) values ($1, 0) on conflict do nothing', [month]);
    return { ran: false, baseline: true, month };
  }
  if (last.m < month) return runPromotion(month);
  return { ran: false, month };
}

/** Checks every 10 minutes. */
function startScheduler() {
  const tick = () => checkSchedule().then(r => { if (r.ran) console.log('Monthly promotion done:', JSON.stringify(r)); })
    .catch(err => console.error('Monthly promotion failed:', err.message));
  tick();
  const timer = setInterval(tick, 10 * 60 * 1000);
  timer.unref();
  return timer;
}

module.exports = { runPromotion, checkSchedule, startScheduler, monthOf };
