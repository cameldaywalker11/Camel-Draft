/*
 * rateLimit.js
 * Limits how often one address can call sensitive routes, to slow down guessing and abuse.
 * (The PIN also locks per account, see pin.service.js.)
 */
const rateLimit = require('express-rate-limit');

const make = (windowMinutes, limit, message) => rateLimit({
  windowMs: windowMinutes * 60 * 1000,
  limit,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ message })
});

module.exports = {
  registerLimiter: make(60, 10, 'Too many sign-ups from this connection. Try again later.'),
  loginLimiter:    make(15, 15, 'Too many login attempts. Try again in a few minutes.'),
  codeLimiter:     make(60, 10, 'Too many code requests. Try again later.'),
  verifyLimiter:   make(15, 20, 'Too many attempts. Try again in a few minutes.'),
  moneyLimiter:    make(1, 20, 'Too many requests. Slow down and try again.')
};
