/*
 * YOUR earnings from PvP Ultra.
 *   node scripts/house-report.js            the last 6 months
 *   node scripts/house-report.js 2026-12    one month
 * rake        = your 10% fee on games between two players
 * engine_win  = money you kept when the Camel Engine beat a player (the player's stake)
 * engine_loss = money you paid out when a player beat the Camel Engine (their winnings minus their own stake)
 * net         = rake + engine_win + engine_loss   (positive = you earned)
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const db = require('../src/config/db');
const money = n => 'GHS ' + Number(n || 0).toFixed(2);
(async () => {
  const month = process.argv[2];
  const { rows } = await db.query(
    `select to_char(date_trunc('month', l.created_at), 'YYYY-MM') as month,
            sum(amount) filter (where kind = 'rake') as rake,
            sum(amount) filter (where kind = 'engine_win') as engine_win,
            sum(amount) filter (where kind = 'engine_loss') as engine_loss,
            sum(amount) filter (where kind = 'event') as event_net,
            sum(amount) as net,
            count(*) filter (where kind = 'rake')::int as player_games,
            count(*) filter (where kind = 'engine_win')::int as engine_won,
            count(*) filter (where kind = 'engine_loss')::int as engine_lost
       from house_ledger l
      where ($1::text is null or to_char(date_trunc('month', l.created_at), 'YYYY-MM') = $1)
      group by 1 order by 1 desc limit 6`, [month || null]);
  if (!rows.length) console.log('No PvP Ultra earnings yet.');
  for (const r of rows) {
    console.log(`\n${r.month}`);
    console.log(`  Games between two players (decided): ${r.player_games}   your fee: ${money(r.rake)}`);
    console.log(`  Against the Camel Engine: engine won ${r.engine_won} (you kept ${money(r.engine_win)}), engine lost ${r.engine_lost} (you paid ${money(Math.abs(r.engine_loss || 0))})`);
    console.log(`  Sunday Special (fees from real players minus prizes paid to real players): ${money(r.event_net)}`);
    console.log(`  NET: ${money(r.net)}`);
  }
  const { rows: [pend] } = await db.query(`select count(*)::int n from ultra_games where status = 'staked'`);
  if (pend.n) console.log(`\n${pend.n} game(s) in progress or waiting to be settled.`);
  await db.pool.end();
})().catch(err => { console.error(err.message); process.exit(1); });
