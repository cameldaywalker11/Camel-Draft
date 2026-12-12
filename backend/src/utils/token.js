/*
 * token.js
 * Login tokens (JWT). The token holds the player's phone number and is signed with
 * JWT_SECRET, so nobody can make or change one without that secret.
 */
const jwt = require('jsonwebtoken');

function secret() {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 32) throw new Error('JWT_SECRET is missing or too short. Use at least 32 characters (see .env.example).');
  return s;
}

const signToken = phone => jwt.sign({}, secret(), { subject: phone, expiresIn: '7d', algorithm: 'HS256' });

/** Returns the phone number inside a valid token, or throws. */
const verifyToken = token => jwt.verify(token, secret(), { algorithms: ['HS256'] }).sub;

module.exports = { signToken, verifyToken, secret };
