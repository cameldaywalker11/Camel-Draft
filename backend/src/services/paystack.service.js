/*
 * paystack.service.js
 * Talks to Paystack: starts deposits, checks payments, sends withdrawals to
 * mobile money, and checks that a webhook message really came from Paystack.
 *
 * Needs PAYSTACK_SECRET_KEY in .env (use the sk_test_ key while building).
 * The key is only ever read from there and never written to logs.
 * Amounts in this file are cedis (GHS). Paystack wants pesewas, so we convert.
 */
const crypto = require('crypto');
const AppError = require('../utils/appError');

const BASE_URL = 'https://api.paystack.co';
// Paystack's codes for the Ghana mobile money networks.
const NETWORK_CODES = { MTN: 'MTN', Telecel: 'VOD', AirtelTigo: 'ATL' };

const toPesewas = ghs => Math.round(ghs * 100);

function secretKey() {
  const key = process.env.PAYSTACK_SECRET_KEY;
  if (!key) throw new AppError('Payments are not set up yet. Please try again later.', 500);
  return key;
}

async function call(method, path, body) {
  let res;
  try {
    res = await fetch(BASE_URL + path, {
      method,
      headers: { Authorization: 'Bearer ' + secretKey(), 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch (err) {
    throw new AppError('Could not reach Paystack. Please try again.', 502);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.status === false) {
    console.error('Paystack error:', res.status, data.message);   // the key is never printed
    const e = new AppError('Paystack could not process this request. Please try again.', 502);
    e.rejected = res.status >= 400 && res.status < 500;          // Paystack clearly said no (nothing was sent)
    throw e;
  }
  return data.data;
}

/**
 * Starts a deposit. Send the player to the returned authorizationUrl.
 * `reference` is the one saved in the transactions table.
 * `callbackUrl` is where Paystack sends the player back (your wallet page).
 */
async function initializeDeposit({ email, amount, reference, callbackUrl }) {
  const data = await call('POST', '/transaction/initialize', {
    email,
    amount: toPesewas(amount),
    currency: 'GHS',
    reference,
    callback_url: callbackUrl
  });
  return { authorizationUrl: data.authorization_url, reference: data.reference };
}

/**
 * Asks Paystack what happened to a payment. Use this to double-check before
 * crediting a deposit: the status must be 'success' AND the amount must match.
 */
async function verifyDeposit(reference) {
  const data = await call('GET', '/transaction/verify/' + encodeURIComponent(reference));
  return { status: data.status, amount: data.amount / 100, currency: data.currency };
}

// +233241234567 -> 0241234567 (the form Paystack expects for Ghana)
const toLocalNumber = n => (n.startsWith('+233') ? '0' + n.slice(4) : n);

/**
 * Sends money to a mobile money number.
 * Returns { status, transferCode }. status is 'success', 'pending' or 'otp'.
 * 'otp' means your Paystack account asks for approval of transfers. You can turn
 * that off in the Paystack dashboard (Settings -> Preferences) if you want.
 * The final result arrives later as a webhook (transfer.success / transfer.failed).
 */
async function sendWithdrawal({ amount, reference, name, momoNumber, network }) {
  const bankCode = NETWORK_CODES[network];
  if (!bankCode) throw new AppError('Unknown mobile money network.', 400);

  const recipient = await call('POST', '/transferrecipient', {
    type: 'mobile_money',
    name,
    account_number: toLocalNumber(momoNumber),
    bank_code: bankCode,
    currency: 'GHS'
  });

  const transfer = await call('POST', '/transfer', {
    source: 'balance',
    amount: toPesewas(amount),
    recipient: recipient.recipient_code,
    reference,
    reason: 'Camel Draft withdrawal'
  });
  return { status: transfer.status, transferCode: transfer.transfer_code };
}

/**
 * Checks the x-paystack-signature header of a webhook.
 * `rawBody` must be the exact bytes Paystack sent (a Buffer), not parsed JSON.
 */
function isValidWebhookSignature(rawBody, signature) {
  if (!signature || !Buffer.isBuffer(rawBody)) return false;
  const expected = crypto.createHmac('sha512', secretKey()).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(String(signature), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { initializeDeposit, verifyDeposit, sendWithdrawal, isValidWebhookSignature, toPesewas, NETWORK_CODES };
