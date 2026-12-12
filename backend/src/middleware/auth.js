/*
 * auth.js
 * requireAuth          - the request must carry a valid login token. Sets req.user.phone.
 * requireVerifiedEmail - the player must have verified their email (used before money moves).
 *
 * Everything a controller needs to know about WHO is asking comes from req.user.phone,
 * never from the request body or address.
 */
const { verifyToken } = require('../utils/token');
const AppError = require('../utils/appError');
const db = require('../config/db');

function requireAuth(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return next(new AppError('Please log in.', 401));
  try {
    req.user = { phone: verifyToken(token) };
    next();
  } catch (err) {
    next(new AppError('Your login has expired. Please log in again.', 401));
  }
}

async function requireVerifiedEmail(req, res, next) {
  try {
    const { rows } = await db.query('select email_verified from players where phone_number = $1', [req.user.phone]);
    if (!rows[0]) return next(new AppError('Account not found.', 404));
    if (!rows[0].email_verified) return next(new AppError('Please verify your email first.', 403));
    next();
  } catch (err) {
    next(err);
  }
}

module.exports = { requireAuth, requireVerifiedEmail };
