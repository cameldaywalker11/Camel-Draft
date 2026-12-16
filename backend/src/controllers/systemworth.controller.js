/*
 * GET /api/players/system-worth  -> the owner's monthly earnings (fees + Camel Engine).
 * ONLY the phone numbers in ADMIN_PHONES (.env, comma separated, e.g. +233241234567) can see it.
 * Everybody else gets "not found", exactly as if the page did not exist.
 */
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/appError');
const ultra = require('../services/ultra.service');

const admins = () => String(process.env.ADMIN_PHONES || '').split(',').map(s => s.trim()).filter(Boolean);

module.exports = asyncHandler(async (req, res) => {
  if (!admins().includes(req.user.phone)) throw new AppError('Not found.', 404);
  res.json(await ultra.systemWorth());
});
