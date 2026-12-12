/*
 * paystack.controller.js
 * The webhook: Paystack calls this address when a payment or transfer finishes.
 * URL to give Paystack (Settings -> API Keys & Webhooks):  https://YOUR-DOMAIN/api/paystack/webhook
 *
 * Every message is checked with Paystack's signature first, so nobody else can fake one.
 * Handling the same message twice is safe: only a 'pending' transaction can be settled.
 */
const paystack = require('../services/paystack.service');
const walletService = require('../services/wallet.service');
const AppError = require('../utils/appError');

// Settles a transaction. Problems with ONE transaction are logged, but we still answer
// Paystack with 200 so it does not keep resending the same message.
async function settle(reference, status, data) {
  try {
    const done = await walletService.settleByReference(reference, status, data);
    if (!done) console.log(`Webhook: ${reference} was already settled, ignored.`);
  } catch (err) {
    if (err instanceof AppError) console.error(`Webhook: could not settle ${reference}:`, err.message);
    else throw err;
  }
}

async function handleEvent(event) {
  const data = event.data || {};
  const reference = data.reference;
  if (!reference) return;

  switch (event.event) {
    case 'charge.success': {
      const tx = await walletService.getTransactionByReference(reference);
      if (!tx || tx.type !== 'deposit' || tx.status !== 'pending') return;
      // The amount Paystack received must be exactly what we asked for.
      if (data.currency !== 'GHS' || Number(data.amount) !== Math.round(tx.amount * 100)) {
        console.error(`Webhook: amount mismatch for ${reference}. Needs a manual check.`);
        return;
      }
      await settle(reference, 'success', { event: event.event, paystackId: data.id });
      break;
    }
    case 'transfer.success': {
      const tx = await walletService.getTransactionByReference(reference);
      if (!tx || tx.type !== 'withdrawal') return;
      await settle(reference, 'success', { event: event.event, transferCode: data.transfer_code });
      break;
    }
    case 'transfer.failed':
    case 'transfer.reversed': {
      const tx = await walletService.getTransactionByReference(reference);
      if (!tx || tx.type !== 'withdrawal') return;
      if (tx.status === 'success') console.error(`Webhook: ${reference} was reversed AFTER it succeeded. Needs a manual refund.`);
      else await settle(reference, 'failed', { event: event.event });
      break;
    }
    default:
      break; // other events are not needed
  }
}

// POST /api/paystack/webhook   (the body is raw bytes, see paystack.routes.js)
async function webhook(req, res) {
  if (!paystack.isValidWebhookSignature(req.body, req.get('x-paystack-signature'))) return res.sendStatus(401);
  let event;
  try { event = JSON.parse(req.body.toString('utf8')); }
  catch (err) { return res.sendStatus(400); }
  try {
    await handleEvent(event);
    res.sendStatus(200);
  } catch (err) {
    console.error('Webhook error:', err);
    res.sendStatus(500);       // Paystack will try again later
  }
}

module.exports = { webhook };
