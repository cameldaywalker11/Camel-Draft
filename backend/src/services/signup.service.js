/*
 * signup.service.js
 * Sign-up in two steps, with NOTHING saved in the database until the email is verified.
 *
 *   start   -> checks the details, emails a 6-digit code, and keeps the details
 *              (with the PIN already hashed) in the server's MEMORY for 10 minutes.
 *   verify  -> if the code is right, the player is saved in the database for the
 *              first time, with email_verified = true. The database then creates the wallet.
 *
 * If the code is never entered, the details simply disappear from memory.
 * Limits: a new code cannot be requested within 60 seconds, and 5 wrong tries cancel the sign-up.
 *
 * Note: the waiting sign-ups live in this one server's memory. If the server restarts,
 * people in the middle of signing up just start again. If you ever run several copies
 * of the server, this store has to move to a shared one such as Redis.
 */
const crypto = require('crypto');
const db = require('../config/db');
const AppError = require('../utils/appError');
const pinService = require('./pin.service');
const emailService = require('./email.service');
const storage = require('./storage.service');

const CODE_MINUTES = 10;
const RESEND_SECONDS = 60;
const MAX_ATTEMPTS = 5;
const MAX_WAITING = 1000;           // stops the memory filling up if someone floods the server (each waiting sign-up also holds a small photo)

const waiting = new Map();          // phone number -> sign-up waiting for its code

const hashCode = (phone, code) => crypto.createHash('sha256').update(`${phone}:${code}`).digest('hex');
const newCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');

// Throw away expired sign-ups every few minutes.
setInterval(() => {
  const now = Date.now();
  for (const [phone, s] of waiting) if (s.expiresAt < now) waiting.delete(phone);
}, 5 * 60 * 1000).unref();

function secondsLeft(sentAt) {
  return Math.max(0, Math.ceil((sentAt + RESEND_SECONDS * 1000 - Date.now()) / 1000));
}

/** Step 1. `details` = { firstName, lastName, otherName, phone, email, pin, picture } (already checked by the controller).
 *  `picture` is { buffer, contentType, ext }: it waits in memory with the other details and is only saved after verification. */
async function start(details) {
  const { firstName, lastName, otherName, phone, email, pin, picture } = details;

  // Reading the database is fine. Nothing is written.
  const { rows } = await db.query(
    'select phone_number from players where phone_number = $1 or lower(email) = $2',
    [phone, email]
  );
  if (rows.length) {
    throw new AppError(
      rows.some(r => r.phone_number === phone)
        ? 'An account with this phone number already exists. Try logging in.'
        : 'An account with this email already exists. Try logging in.',
      409
    );
  }

  const previous = waiting.get(phone);
  if (previous && secondsLeft(previous.sentAt) > 0) {
    throw new AppError(`Please wait ${secondsLeft(previous.sentAt)} seconds before asking for another code.`, 429);
  }

  const pinHash = await pinService.hashPin(pin);          // the PIN itself is never kept
  const code = newCode();
  if (waiting.size >= MAX_WAITING) waiting.delete(waiting.keys().next().value);

  waiting.set(phone, {
    firstName, lastName, otherName, email, pinHash, picture,
    codeHash: hashCode(phone, code),
    attempts: 0,
    sentAt: Date.now(),
    expiresAt: Date.now() + CODE_MINUTES * 60 * 1000
  });

  try {
    await emailService.sendCodeEmail(email, code, CODE_MINUTES);
  } catch (err) {
    waiting.delete(phone);                                // nothing is kept if the email could not be sent
    throw err;
  }
}

/** Sends a fresh code for a sign-up that is already waiting. */
async function resend(phone) {
  const s = waiting.get(phone);
  if (!s || s.expiresAt < Date.now()) throw new AppError('Your sign-up has expired. Please start again.', 400);
  if (secondsLeft(s.sentAt) > 0) throw new AppError(`Please wait ${secondsLeft(s.sentAt)} seconds before asking for another code.`, 429);

  const code = newCode();
  s.codeHash = hashCode(phone, code);
  s.attempts = 0;
  s.sentAt = Date.now();
  s.expiresAt = Date.now() + CODE_MINUTES * 60 * 1000;
  await emailService.sendCodeEmail(s.email, code, CODE_MINUTES);
}

/** Step 2. If the code is right, saves the player in the database and returns the new row. */
async function verify(phone, code) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new AppError('Enter the 6-digit code.', 400);

  const s = waiting.get(phone);
  if (!s || s.expiresAt < Date.now()) {
    waiting.delete(phone);
    throw new AppError('That code has expired. Please start again.', 400);
  }
  if (s.attempts >= MAX_ATTEMPTS) {
    waiting.delete(phone);
    throw new AppError('Too many wrong tries. Please start again.', 429);
  }

  const a = Buffer.from(hashCode(phone, code), 'hex');
  const b = Buffer.from(s.codeHash, 'hex');
  if (!(a.length === b.length && crypto.timingSafeEqual(a, b))) {
    s.attempts += 1;
    const left = MAX_ATTEMPTS - s.attempts;
    throw new AppError(left > 0 ? `Wrong code. ${left} ${left === 1 ? 'try' : 'tries'} left.` : 'Wrong code. Please start again.', 400);
  }

  // The email is verified. Now the photo is saved, and then the details go into the database
  // for the first time. If saving the photo fails, the sign-up stays waiting so the player can press Verify again.
  const pictureUrl = await storage.uploadProfilePicture(s.picture);
  let player;
  try {
    const { rows } = await db.query(
      `insert into players (phone_number, first_name, last_name, other_name, email, pin_hash, profile_picture_url, email_verified, email_verified_at)
       values ($1, $2, $3, $4, $5, $6, $7, true, now()) returning *`,
      [phone, s.firstName, s.lastName, s.otherName, s.email, s.pinHash, pictureUrl]
    );
    player = rows[0];                                     // the database also creates the wallet
  } catch (err) {
    await storage.deleteByUrl(pictureUrl);                // do not leave an unused picture behind
    if (err.code === '23505') {
      waiting.delete(phone);
      throw new AppError('An account with these details already exists. Try logging in.', 409);
    }
    throw err;
  }
  waiting.delete(phone);
  return player;
}

module.exports = { start, resend, verify };
