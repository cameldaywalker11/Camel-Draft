/*
 * auth.controller.js
 * Sign up (in two steps, nothing is saved until the email is verified), log in with a PIN,
 * and "who am I".
 */
const AppError = require('../utils/appError');
const asyncHandler = require('../utils/asyncHandler');
const { signToken } = require('../utils/token');
const { normalizePhone, isEmail, cleanName, clientPlayer } = require('../utils/validate');
const pinService = require('../services/pin.service');
const signupService = require('../services/signup.service');
const storage = require('../services/storage.service');
const playerService = require('../services/player.service');

// POST /api/auth/signup/start  { firstName, lastName, otherName?, phone, email, pin, picture }
// `picture` is the profile photo as a data URL (the page shrinks it first). It is required.
// Checks the details and emails a 6-digit code. Saves NOTHING in the database (or in storage).
const signupStart = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const phone = normalizePhone(b.phone);
  if (!phone) throw new AppError('Enter a valid phone number, like 0241234567.', 400);
  const firstName = cleanName(b.firstName, 'First name');
  const lastName = cleanName(b.lastName, 'Last name');
  const otherName = cleanName(b.otherName, 'Other name', { required: false });
  if (!isEmail(b.email)) throw new AppError('Enter a valid email address.', 400);
  const email = b.email.trim().toLowerCase();
  if (typeof b.pin !== 'string' || !pinService.isValidPinFormat(b.pin)) throw new AppError('The PIN must be 4 to 6 digits.', 400);

  if (!b.picture) throw new AppError('Add your profile picture.', 400);
  const picture = storage.parseImage(b.picture);

  await signupService.start({ firstName, lastName, otherName, phone, email, pin: b.pin, picture });
  res.json({ message: 'We sent a 6-digit code to your email.', phone });
});

// POST /api/auth/signup/resend  { phone }
const signupResend = asyncHandler(async (req, res) => {
  const phone = normalizePhone((req.body || {}).phone);
  if (!phone) throw new AppError('Enter a valid phone number.', 400);
  await signupService.resend(phone);
  res.json({ message: 'We sent a new code to your email.' });
});

// POST /api/auth/signup/verify  { phone, code }
// Right code -> the account is saved in the database for the first time, and the player is logged in.
const signupVerify = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const phone = normalizePhone(b.phone);
  if (!phone) throw new AppError('Enter a valid phone number.', 400);
  const player = await signupService.verify(phone, b.code);
  res.status(201).json({ token: signToken(phone), player: clientPlayer(player) });
});

// POST /api/auth/login  { phone, pin }
const login = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const phone = normalizePhone(b.phone);
  if (!phone) throw new AppError('Wrong phone number or PIN.', 401);
  const player = await pinService.verifyPin(phone, b.pin);   // throws if wrong or locked
  res.json({ token: signToken(phone), player: clientPlayer(player) });
});

// GET /api/auth/me   (logged in)
const me = asyncHandler(async (req, res) => {
  res.json({ player: clientPlayer(await playerService.getPlayer(req.user.phone)) });
});

module.exports = { signupStart, signupResend, signupVerify, login, me };
