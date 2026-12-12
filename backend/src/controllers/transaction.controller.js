/*
 * transaction.controller.js
 * A player's own transactions. The phone number comes from the login token,
 * so one player can never see another player's transactions.
 */
const asyncHandler = require('../utils/asyncHandler');
const walletService = require('../services/wallet.service');

// GET /api/transactions?type=&status=&page=&limit=
const list = asyncHandler(async (req, res) => {
  const { type, status, page, limit } = req.query;
  res.json(await walletService.listTransactions(req.user.phone, { type, status, page, limit }));
});

module.exports = { list };
