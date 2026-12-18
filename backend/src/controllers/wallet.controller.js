/*
 * wallet.controller.js
 * Balance, deposits and withdrawals.
 *
 * The balance changes ONLY when a transaction becomes 'success'. For deposits that
 * happens when Paystack confirms the payment (webhook, or the status check below).
 */
const AppError = require('../utils/appError');
const asyncHandler = require('../utils/asyncHandler');
const { normalizePhone, readAmount } = require('../utils/validate');
const walletService = require('../services/wallet.service');
const paystack = require('../services/paystack.service');
const playerService = require('../services/player.service');

// GET /api/wallet
const getWallet = asyncHandler(async (req, res) => {
  res.json({ ...(await walletService.getWallet(req.user.phone)), withdrawal: walletService.withdrawalRules() });
});

// POST /api/wallet/deposit  { amount }  -> { authorizationUrl, reference }
const startDeposit = asyncHandler(async (req, res) => {
  const amount = readAmount(req.body);
  const callbackUrl = process.env.PAYSTACK_CALLBACK_URL;
  if (!callbackUrl) throw new AppError('Payments are not set up yet. Please try again later.', 500);

  const player = await playerService.getPlayer(req.user.phone);
  const tx = await walletService.createDeposit(req.user.phone, amount);   // pending

  try {
    const init = await paystack.initializeDeposit({ email: player.email, amount, reference: tx.reference, callbackUrl });
    res.json({ authorizationUrl: init.authorizationUrl, reference: tx.reference });
  } catch (err) {
    await walletService.settleByReference(tx.reference, 'failed', { error: 'could not start payment' }).catch(() => {});
    throw err;
  }
});

// GET /api/wallet/deposit/:reference/status  -> { status }
// The page calls this after Paystack sends the player back. It asks Paystack directly,
// so the balance is right even if the webhook is late.
const depositStatus = asyncHandler(async (req, res) => {
  const tx = await walletService.getTransactionByReference(req.params.reference);
  if (!tx || tx.type !== 'deposit' || tx.phone_number !== req.user.phone) throw new AppError('Payment not found.', 404);

  if (tx.status === 'pending') {
    const check = await paystack.verifyDeposit(tx.reference);
    if (check.status === 'success' && check.currency === 'GHS' && Math.round(check.amount * 100) === Math.round(tx.amount * 100)) {
      await walletService.settleByReference(tx.reference, 'success', { via: 'status check' });
      return res.json({ status: 'success' });
    }
    if (check.status === 'failed' || check.status === 'reversed') {
      await walletService.settleByReference(tx.reference, 'failed', { via: 'status check', paystack: check.status });
      return res.json({ status: 'failed' });
    }
    return res.json({ status: 'pending' });          // still paying, or abandoned for now
  }
  res.json({ status: tx.status });
});

// POST /api/wallet/withdraw  { amount, network, momoNumber }
const withdraw = asyncHandler(async (req, res) => {
  const amount = readAmount(req.body);
  const network = String((req.body || {}).network || '');
  if (!paystack.NETWORK_CODES[network]) throw new AppError('Choose a mobile money network.', 400);
  const momoNumber = normalizePhone((req.body || {}).momoNumber);
  if (!momoNumber || !momoNumber.startsWith('+233')) throw new AppError('Enter a valid Ghana mobile money number.', 400);

  const player = await playerService.getPlayer(req.user.phone);
  const { fee } = walletService.withdrawalRules();
  const receive = Math.round((amount - fee) * 100) / 100;                  // what Paystack sends to the player's phone
  const tx = await walletService.createWithdrawal(req.user.phone, amount, { network, momoNumber, fee, receive });   // pending; the wallet pays the full amount

  try {
    const sent = await paystack.sendWithdrawal({
      amount: receive, reference: tx.reference, name: `${player.first_name} ${player.last_name}`, momoNumber, network
    });
    if (sent.status === 'success') {
      await walletService.settleByReference(tx.reference, 'success', { transferCode: sent.transferCode });
      return res.status(201).json({ status: 'success', reference: tx.reference, fee, receive });
    }
    // 'pending' or 'otp': Paystack finishes it later and tells us by webhook.
    res.status(202).json({ status: 'pending', reference: tx.reference, fee, receive });
  } catch (err) {
    if (err.rejected) {
      // Paystack clearly refused, so nothing was sent and the request can be cancelled.
      await walletService.settleByReference(tx.reference, 'failed', { error: 'rejected by Paystack' }).catch(() => {});
      throw new AppError('Your withdrawal could not be sent. You have not been charged. Please try again later.', 502);
    }
    // We do not know if the money was sent (for example the network dropped), so the
    // request stays pending until Paystack's webhook settles it. It is never marked failed by guess.
    console.error('Withdrawal result unknown for', tx.reference, err.message);
    res.status(202).json({ status: 'pending', reference: tx.reference, fee, receive });
  }
});

module.exports = { getWallet, startDeposit, depositStatus, withdraw };
