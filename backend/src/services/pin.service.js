/*
 * pin.service.js
 * Everything about the PIN: checking its shape, hashing it, checking it at login,
 * and locking the account after too many wrong tries.
 *
 * The PIN is never stored as typed. Only a bcrypt hash goes in players.pin_hash.
 */
const bcrypt = require('bcryptjs');
const db = require('../config/db');
const AppError = require('../utils/appError');

const MAX_ATTEMPTS = 5;     // wrong tries before the account locks
const LOCK_MINUTES = 15;    // how long the lock lasts
const ROUNDS = 12;          // bcrypt cost

// Used so a login for a number that does not exist takes as long as a real one.
const DUMMY_HASH = bcrypt.hashSync('0000', ROUNDS);

const isValidPinFormat = pin => typeof pin === 'string' && /^\d{4,6}$/.test(pin);

async function hashPin(pin) {
  if (!isValidPinFormat(pin)) throw new AppError('The PIN must be 4 to 6 digits.', 400);
  return bcrypt.hash(pin, ROUNDS);
}

// The player row without anything secret in it.
function publicPlayer(player) {
  const { pin_hash, failed_pin_attempts, locked_until, ...safe } = player;
  return safe;
}

/**
 * Checks a phone number and PIN. Returns the player when correct.
 * Throws an AppError when the PIN is wrong or the account is locked.
 * The wrong-number and wrong-PIN messages are the same, so nobody can use
 * the login to find out which phone numbers have accounts.
 */
async function verifyPin(phone, pin) {
  const { rows } = await db.query('select * from players where phone_number = $1', [phone]);
  const player = rows[0];

  if (!player) {
    await bcrypt.compare(String(pin), DUMMY_HASH);
    throw new AppError('Wrong phone number or PIN.', 401);
  }

  if (player.locked_until && new Date(player.locked_until) > new Date()) {
    const mins = Math.ceil((new Date(player.locked_until) - Date.now()) / 60000);
    throw new AppError(`Too many wrong attempts. Try again in ${mins} minute(s).`, 429);
  }

  const correct = isValidPinFormat(pin) && await bcrypt.compare(pin, player.pin_hash);

  if (!correct) {
    // Count the failure. If an old lock has expired, counting starts again at 1.
    await db.query(
      `update players set
         failed_pin_attempts = case when locked_until is not null and locked_until <= now()
                                    then 1 else failed_pin_attempts + 1 end,
         locked_until = case when (case when locked_until is not null and locked_until <= now()
                                        then 1 else failed_pin_attempts + 1 end) >= $2
                             then now() + ($3 || ' minutes')::interval else null end
       where phone_number = $1`,
      [phone, MAX_ATTEMPTS, String(LOCK_MINUTES)]
    );
    throw new AppError('Wrong phone number or PIN.', 401);
  }

  if (player.failed_pin_attempts !== 0 || player.locked_until) {
    await db.query(
      'update players set failed_pin_attempts = 0, locked_until = null where phone_number = $1',
      [phone]
    );
  }
  return publicPlayer(player);
}

// Lets a logged-in player change their PIN (they must know the old one).
async function changePin(phone, oldPin, newPin) {
  await verifyPin(phone, oldPin);
  const newHash = await hashPin(newPin);
  await db.query('update players set pin_hash = $2 where phone_number = $1', [phone, newHash]);
}

module.exports = { isValidPinFormat, hashPin, verifyPin, changePin, publicPlayer };
