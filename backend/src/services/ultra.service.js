/*
 * ultra.service.js
 * The money of PVP ULTRA (every amount in cedis, 2 decimals).
 *
 *   startStakes  takes the stake from every human player, all together or not at all
 *   settle       pays the winner (pot minus your fee), or gives every stake back after a draw; records your earnings
 *   refundGame   gives every stake back (used when a game could not start, or the server restarted in the middle of one)
 *   recoverStale finishes games that were left unsettled (after a restart)
 *
 * Against a human:  pot = 2 x stake. Winner gets pot - fee. You keep the fee ("rake").
 * Against the Camel Engine (always shown as a computer): the player stakes; the engine plays with YOUR money (an equal stake).
 *   player wins  -> the player gets pot - fee. Your result = -(payout - stake)
 *   player loses -> you keep the player's stake. Your result = +stake
 *   draw         -> the stake is given back. Your result = 0
 * Every movement has a unique reference, so running anything twice can never pay twice.
 * Settings (.env): ULTRA_STAKE (1), ULTRA_FEE_PERCENT (10).
 */
const db = require('../config/db');
const AppError = require('../utils/appError');

const r2 = n => Math.round(n * 100) / 100;
function config() {
  const stake = Number(process.env.ULTRA_STAKE);
  const fee = Number(process.env.ULTRA_FEE_PERCENT);
  return { stake: Number.isFinite(stake) && stake > 0 ? r2(stake) : 1, feePercent: Number.isFinite(fee) && fee >= 0 && fee < 100 ? fee : 10 };
}
/** What a win pays, the fee, and the pot, for display and for settling. */
function terms(stake = config().stake, feePercent = config().feePercent) {
  const pot = r2(stake * 2), fee = r2(pot * feePercent / 100);
  return { stake, pot, fee, payout: r2(pot - fee) };
}

async function insertTx(client, { phone, type, amount, reference, description }) {
  const r = await client.query(
    `insert into transactions (phone_number, type, status, amount, reference, description, provider)
     select $1::text, $2::text, 'success', $3::numeric, $4::text, $5::text, 'camel_draft'
      where not exists (select 1 from transactions where reference = $4::text)`,
    [phone, type, amount, reference, description]);
  return r.rowCount === 1;
}

async function balanceOf(phone) {
  const { rows } = await db.query('select balance from wallets where phone_number = $1', [phone]);
  return rows[0] ? Number(rows[0].balance) : 0;
}

async function pickEngine(busyPhones = []) {
  const { rows } = await db.query(
    `select * from players where is_engine and not (phone_number = any($1::text[]))
        and phone_number not in (select en.phone_number from event_entries en join events x on x.id = en.event_id where en.is_engine and x.status = 'running')
      order by random() limit 1`, [busyPhones]);
  return rows[0] || null;
}

/**
 * Takes the stake of every human in the game, in one database transaction.
 * If a player cannot pay, nothing is taken from anybody and the error carries that player's phone in .lowPhone.
 */
async function startStakes({ gameRef, mode, blue, yellow, humans }) {
  const { stake, feePercent } = config();
  try {
    await db.withTransaction(async client => {
      await client.query(
        `insert into ultra_games (game_ref, mode, blue_phone, yellow_phone, stake, fee_percent) values ($1, $2, $3, $4, $5, $6)`,
        [gameRef, mode, blue, yellow, stake, feePercent]);
      for (const phone of humans) {
        try {
          await insertTx(client, { phone, type: 'stake', amount: stake, reference: `ultra-stake-${gameRef}-${phone}`, description: mode === 'ultra' ? 'PvP Ultra stake' : 'PvP Ultra stake (against the Camel Engine)' });
        } catch (err) {
          if (err.code === '23514') { const e = new AppError('Not enough balance for the PvP Ultra stake.', 402); e.lowPhone = phone; throw e; }
          throw err;
        }
      }
    });
  } catch (err) { throw err; }
  return terms(stake, feePercent);
}

/** Remember how the game ended BEFORE the money moves, so a failure in between can be finished later. */
async function markEnded(gameRef, winnerPhone) {
  await db.query(`update ultra_games set ended_at = now(), ended_winner = $2 where game_ref = $1 and ended_at is null`, [gameRef, winnerPhone || '']);
}

/** Pays the winner or refunds a draw, and writes your earnings. Safe to call twice. Returns what happened for each human. */
async function settle(gameRef, winnerPhone) {
  await markEnded(gameRef, winnerPhone);
  return db.withTransaction(async client => {
    const { rows: [g] } = await client.query('select * from ultra_games where game_ref = $1 for update', [gameRef]);
    if (!g) return null;
    const t = terms(Number(g.stake), Number(g.fee_percent));
    const engineGame = g.mode === 'ultra_engine';
    const out = { mode: g.mode, stake: t.stake, fee: 0, payout: 0, refunded: 0, winner: winnerPhone || null };
    if (g.status !== 'staked') { out.already = true; out.payout = Number(g.payout || 0); out.fee = Number(g.fee || 0); return out; }
    const isEnginePhone = async phone => (await client.query('select is_engine from players where phone_number = $1', [phone])).rows[0]?.is_engine === true;
    const humans = [];
    for (const ph of [g.blue_phone, g.yellow_phone]) if (!(await isEnginePhone(ph))) humans.push(ph);
    if (!winnerPhone) {
      for (const ph of humans) await insertTx(client, { phone: ph, type: 'refund', amount: t.stake, reference: `ultra-refund-${gameRef}-${ph}`, description: 'PvP Ultra draw: stake returned' });
      out.refunded = t.stake;
    } else if (humans.includes(winnerPhone)) {
      await insertTx(client, { phone: winnerPhone, type: 'payout', amount: t.payout, reference: `ultra-payout-${gameRef}`, description: 'PvP Ultra win' });
      out.payout = t.payout; out.fee = t.fee;
      if (engineGame) await client.query(`insert into house_ledger (game_ref, kind, amount) values ($1, 'engine_loss', $2) on conflict do nothing`, [gameRef, -r2(t.payout - t.stake)]);
      else await client.query(`insert into house_ledger (game_ref, kind, amount) values ($1, 'rake', $2) on conflict do nothing`, [gameRef, t.fee]);
    } else if (engineGame) {                                   // the engine won: you keep the player's stake
      await client.query(`insert into house_ledger (game_ref, kind, amount) values ($1, 'engine_win', $2) on conflict do nothing`, [gameRef, t.stake]);
    }
    await client.query(`update ultra_games set status = 'settled', settled_at = now(), fee = $2, payout = $3 where game_ref = $1`, [gameRef, out.fee, out.payout]);
    return out;
  });
}

/** Gives every stake back (nobody wins, you earn nothing). */
async function refundGame(gameRef, why = 'PvP Ultra game cancelled: stake returned') {
  return db.withTransaction(async client => {
    const { rows: [g] } = await client.query('select * from ultra_games where game_ref = $1 for update', [gameRef]);
    if (!g || g.status !== 'staked') return false;
    const { rows } = await client.query(`select phone_number from transactions where reference like $1`, [`ultra-stake-${gameRef}-%`]);
    for (const { phone_number: ph } of rows) await insertTx(client, { phone: ph, type: 'refund', amount: Number(g.stake), reference: `ultra-refund-${gameRef}-${ph}`, description: why });
    await client.query(`update ultra_games set status = 'refunded', settled_at = now() where game_ref = $1`, [gameRef]);
    return true;
  });
}

let lastRecovery = 0;
/** Games still 'staked' that this server is not playing (the server restarted): finish them properly. Runs at most once a minute. */
async function recoverStale(activeRefs = new Set(), force = false) {
  if (!force && Date.now() - lastRecovery < 60 * 1000) return 0;
  lastRecovery = Date.now();
  const { rows } = await db.query(`select game_ref, ended_at, ended_winner from ultra_games where status = 'staked' and created_at < now() - interval '40 seconds'`);
  let n = 0;
  for (const g of rows) {
    if (activeRefs.has(g.game_ref)) continue;
    try {
      if (g.ended_at) await settle(g.game_ref, g.ended_winner || null);            // it had ended: finish the payment
      else await refundGame(g.game_ref, 'PvP Ultra game interrupted: stake returned');  // it never ended: give the money back
      n++;
    } catch (err) { console.error('Could not recover PvP Ultra game', g.game_ref, err.message); }
  }
  return n;
}

/** YOUR "System Worth" for one calendar month (UTC = Ghana time). month = 'YYYY-MM' or nothing for the current month. */
async function systemWorth() {
  const q = async offset => (await db.query(
    `select to_char(date_trunc('month', now()) + ($1 || ' month')::interval, 'YYYY-MM') as month,
            coalesce(sum(amount) filter (where kind = 'rake'), 0)::float as fees,
            coalesce(sum(amount) filter (where kind = 'engine_win'), 0)::float as engine_win,
            coalesce(sum(amount) filter (where kind = 'engine_loss'), 0)::float as engine_loss,
            coalesce(sum(amount) filter (where kind = 'event'), 0)::float as events,
            count(*) filter (where kind = 'event')::int as events_n,
            count(*) filter (where kind = 'rake')::int as player_games,
            count(*) filter (where kind = 'engine_win')::int as engine_won,
            count(*) filter (where kind = 'engine_loss')::int as engine_lost
       from house_ledger
      where created_at >= date_trunc('month', now()) + ($1 || ' month')::interval
        and created_at <  date_trunc('month', now()) + ($1 || ' month')::interval + interval '1 month'`, [String(offset)])).rows[0];
  const shape = r => {
    const engineNet = r.engine_win + r.engine_loss, decided = r.engine_won + r.engine_lost;
    return { month: r.month, fees: r2(r.fees), engineNet: r2(engineNet), engineWin: r2(r.engine_win), engineLoss: r2(-r.engine_loss),
      events: r2(r.events), eventsCount: r.events_n, total: r2(r.fees + engineNet + r.events), playerGames: r.player_games, engineWon: r.engine_won, engineLost: r.engine_lost,
      engineWinRate: decided ? Math.round(r.engine_won * 1000 / decided) / 10 : null };
  };
  const { rows: [d] } = await db.query(`select (extract(day from (date_trunc('month', now()) + interval '1 month') - now()))::int as days_left`);
  return { feePercent: config().feePercent, daysLeft: d.days_left, current: shape(await q(0)), previous: shape(await q(-1)) };
}

module.exports = { systemWorth, config, terms, balanceOf, pickEngine, startStakes, settle, refundGame, recoverStale };
