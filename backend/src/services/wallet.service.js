/*
 * wallet.service.js
 * Reads a player's wallet and transactions, and creates deposit and withdrawal
 * records. The balance itself is changed by the database, automatically, when a
 * transaction's status becomes 'success' (see database/002_wallet_and_transactions.sql).
 *
 * Every function takes the player's phone number. The route must get it from the
 * login token, never from anything the browser sends.
 */
const crypto = require('crypto');
const db = require('../config/db');
const AppError = require('../utils/appError');

const TX_COLUMNS = 'id, type, status, amount, currency, balance_before, balance_after, reference, description, created_at, completed_at';
const TYPES = ['deposit', 'withdrawal', 'stake', 'payout', 'refund'];
const STATUSES = ['pending', 'success', 'failed', 'cancelled'];

// Paystack references must be lowercase letters, digits and dashes only.
const newReference = prefix => `${prefix}-${crypto.randomBytes(12).toString('hex')}`;

// pg returns numeric columns as text, so turn them into numbers.
function shape(row) {
  if (!row) return row;
  const out = { ...row };
  for (const k of ['amount', 'balance_before', 'balance_after']) {
    if (out[k] !== null && out[k] !== undefined) out[k] = Number(out[k]);
  }
  return out;
}

/** Withdrawal rules. The Paystack transfer fee is taken OUT of what the player withdraws, so the wallet is debited the full
 *  amount, Paystack is sent (amount - fee) and Paystack's own fee is paid from the difference: it can never run short. */
function withdrawalRules() {
  const num = (k, d) => { const v = Number(process.env[k]); return Number.isFinite(v) && v >= 0 ? v : d; };
  return { min: num('WITHDRAWAL_MIN', 3), fee: num('WITHDRAWAL_FEE', 1) };
}

function checkAmount(amount) {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) {
    throw new AppError('Enter an amount in cedis with at most 2 decimal places.', 400);
  }
}

async function getWallet(phone) {
  const { rows } = await db.query(
    'select balance, total_deposited, total_withdrawn, currency from wallets where phone_number = $1',
    [phone]
  );
  const w = rows[0];
  if (!w) throw new AppError('Wallet not found.', 404);
  return {
    balance: Number(w.balance),
    totalDeposited: Number(w.total_deposited),
    totalWithdrawn: Number(w.total_withdrawn),
    currency: w.currency
  };
}

/** Starts a deposit. It stays 'pending' until Paystack confirms the payment. */
async function createDeposit(phone, amount, minimum = 1) {
  checkAmount(amount);
  if (amount < minimum) throw new AppError(`The minimum deposit is GHS ${minimum.toFixed(2)}.`, 400);
  const reference = newReference('dep');
  const { rows } = await db.query(
    `insert into transactions (phone_number, type, amount, reference, description)
     values ($1, 'deposit', $2, $3, 'Paystack deposit') returning ${TX_COLUMNS}`,
    [phone, amount, reference]
  );
  return shape(rows[0]);
}

/**
 * Records a withdrawal request as 'pending'.
 * Money already promised to other pending withdrawals does not count as available,
 * so a player cannot start two withdrawals that together are more than the balance.
 * `destination` (network and number) is kept in provider_data.
 */
async function createWithdrawal(phone, amount, destination, minimum = withdrawalRules().min) {
  checkAmount(amount);
  if (amount - withdrawalRules().fee <= 0) throw new AppError('That amount is too small to cover the transfer fee.', 400);
  if (amount < minimum) throw new AppError(`The minimum withdrawal is GHS ${minimum.toFixed(2)}.`, 400);
  return db.withTransaction(async client => {
    const w = await client.query('select balance from wallets where phone_number = $1 for update', [phone]);
    if (!w.rowCount) throw new AppError('Wallet not found.', 404);
    const pending = await client.query(
      `select coalesce(sum(amount), 0) as total from transactions
        where phone_number = $1 and type = 'withdrawal' and status = 'pending'`,
      [phone]
    );
    const available = Number(w.rows[0].balance) - Number(pending.rows[0].total);
    if (amount > available) throw new AppError('You do not have enough balance for that withdrawal.', 400);
    const { rows } = await client.query(
      `insert into transactions (phone_number, type, amount, reference, description, provider_data)
       values ($1, 'withdrawal', $2, $3, $4, $5) returning ${TX_COLUMNS}`,
      [phone, amount, newReference('wd'), `${destination.network} ${destination.momoNumber}`, JSON.stringify(destination)]
    );
    return shape(rows[0]);
  });
}

/**
 * Moves a PENDING transaction to success, failed or cancelled.
 * Returns the updated row, or null if it was not pending (already handled), so
 * Paystack sending the same message twice cannot add the money twice.
 */
async function settleByReference(reference, status, providerData) {
  if (!STATUSES.includes(status) || status === 'pending') throw new Error('Invalid status');
  try {
    const { rows } = await db.query(
      `update transactions
          set status = $2, provider_data = coalesce($3::jsonb, provider_data)
        where reference = $1 and status = 'pending'
        returning ${TX_COLUMNS}, phone_number`,
      [reference, status, providerData ? JSON.stringify(providerData) : null]
    );
    return rows[0] ? shape(rows[0]) : null;
  } catch (err) {
    if (err.code === '23514') throw new AppError('Not enough balance to complete this.', 400); // wallet would go below zero
    throw err;
  }
}

async function getTransactionByReference(reference) {
  const { rows } = await db.query(`select ${TX_COLUMNS}, phone_number, provider_data from transactions where reference = $1`, [reference]);
  return shape(rows[0]) || null;
}

/** One player's own transactions, newest first. */
async function listTransactions(phone, { type, status, page = 1, limit = 20 } = {}) {
  page = Math.max(1, parseInt(page, 10) || 1);
  limit = Math.min(50, Math.max(1, parseInt(limit, 10) || 20));
  const where = ['phone_number = $1'];
  const params = [phone];
  if (type && TYPES.includes(type)) { params.push(type); where.push(`type = $${params.length}`); }
  if (status && STATUSES.includes(status)) { params.push(status); where.push(`status = $${params.length}`); }
  params.push(limit + 1, (page - 1) * limit);      // one extra row tells us if there is a next page
  const { rows } = await db.query(
    `select ${TX_COLUMNS} from transactions
      where ${where.join(' and ')}
      order by created_at desc, id desc
      limit $${params.length - 1} offset $${params.length}`,
    params
  );
  return { transactions: rows.slice(0, limit).map(shape), page, hasMore: rows.length > limit };
}

module.exports = {
  newReference, withdrawalRules, getWallet, createDeposit, createWithdrawal,
  settleByReference, getTransactionByReference, listTransactions
};
