/*
 * game.service.js
 * Moves money for games, using the transactions table:
 *   start of a game  -> takeStakes   (a 'stake' transaction for each player)
 *   game finished    -> payWinner    (a 'payout' transaction for the winner)
 *   game cancelled   -> refundStakes (a 'refund' transaction for each player)
 *
 * Every transaction gets a fixed reference built from the game id, such as
 * "stake-42-+233241234567". The database does not allow two transactions with
 * the same reference, so calling a function twice can never charge or pay twice.
 *
 * The winner gets both stakes minus the platform fee (GAME_FEE_PERCENT in .env,
 * 10 if not set). The fee stays with the platform.
 */
const db = require('../config/db');
const AppError = require('../utils/appError');

const round2 = n => Math.round(n * 100) / 100;
const feePercent = () => {
  const f = Number(process.env.GAME_FEE_PERCENT);
  return Number.isFinite(f) && f >= 0 && f < 100 ? f : 10;
};
const stakeRef = (gameId, phone) => `stake-${gameId}-${phone}`;

/**
 * Adds a successful transaction ONLY if its reference is not used yet.
 * Returns true if it was added, false if it already existed.
 * (A plain "on conflict do nothing" is not safe here: the database would still
 * change the balance before noticing the duplicate.)
 * If two identical requests arrive at the very same moment, one fails with
 * error 23505 and its balance change is undone with it.
 */
async function insertOnce(client, { phone, type, amount, reference, description }) {
  const r = await client.query(
    `insert into transactions (phone_number, type, status, amount, reference, description)
     select $1::text, $2::text, 'success', $3::numeric, $4::text, $5::text
      where not exists (select 1 from transactions where reference = $4::text)`,
    [phone, type, amount, reference, description]
  );
  return r.rowCount === 1;
}

function checkStake(stake) {
  if (typeof stake !== 'number' || !Number.isFinite(stake) || stake <= 0 || Math.abs(stake * 100 - Math.round(stake * 100)) > 1e-6) {
    throw new AppError('Invalid stake.', 400);
  }
}

/** Takes the stake from both players. If either cannot pay, neither is charged. */
async function takeStakes(gameId, phones, stake) {
  checkStake(stake);
  if (new Set(phones).size !== 2) throw new AppError('A game needs two different players.', 400);

  return db.withTransaction(async client => {
    for (const phone of phones) {
      try {
        await insertOnce(client, { phone, type: 'stake', amount: stake, reference: stakeRef(gameId, phone), description: `Stake for game ${gameId}` });
      } catch (err) {
        if (err.code === '23514') throw new AppError('A player does not have enough balance for this stake.', 402);
        if (err.code === '23505') throw new AppError('This game is already being set up. Try again.', 409);
        throw err;
      }
    }
    return { gameId, stake, pot: round2(stake * 2) };
  });
}

/** Pays the winner. Safe to call more than once for the same game. */
async function payWinner(gameId, winnerPhone) {
  const stakeRow = await db.query('select amount from transactions where reference = $1 and status = $2', [stakeRef(gameId, winnerPhone), 'success']);
  if (!stakeRow.rowCount) throw new AppError('No stake was taken from this player for this game.', 400);

  const stake = Number(stakeRow.rows[0].amount);
  const fee = feePercent();
  const payout = round2(stake * 2 * (100 - fee) / 100);

  let added;
  try {
    added = await insertOnce(db, { phone: winnerPhone, type: 'payout', amount: payout, reference: `payout-${gameId}`, description: `Winnings from game ${gameId}` });
  } catch (err) {
    if (err.code !== '23505') throw err;
    added = false;                                   // someone else paid it at the same moment
  }
  return { gameId, winner: winnerPhone, payout, feePercent: fee, alreadyPaid: !added };
}

/** Gives the stakes back, for example when a game is cancelled before it finishes. */
async function refundStakes(gameId, phones) {
  const paidOut = await db.query('select 1 from transactions where reference = $1', [`payout-${gameId}`]);
  if (paidOut.rowCount) throw new AppError('This game has already been paid out.', 400);

  return db.withTransaction(async client => {
    let refunded = 0;
    for (const phone of phones) {
      const s = await client.query('select amount from transactions where reference = $1 and status = $2', [stakeRef(gameId, phone), 'success']);
      if (!s.rowCount) continue;                       // nothing was taken from this player
      const added = await insertOnce(client, { phone, type: 'refund', amount: s.rows[0].amount, reference: `refund-${gameId}-${phone}`, description: `Refund for game ${gameId}` });
      if (added) refunded++;
    }
    return { gameId, refunded };
  });
}

module.exports = { takeStakes, payWinner, refundStakes, feePercent };
