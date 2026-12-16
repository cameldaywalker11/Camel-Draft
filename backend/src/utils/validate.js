/*
 * validate.js
 * Small checks used by the controllers. Every value that comes from the browser is checked here.
 */
const AppError = require('./appError');

/** 0241234567 or +233241234567 -> +233241234567. Returns null if it is not a phone number. */
function normalizePhone(value) {
  if (typeof value !== 'string') return null;
  const d = value.replace(/[\s-]/g, '');
  if (/^0\d{9}$/.test(d)) return '+233' + d.slice(1);
  if (/^\+[1-9]\d{7,14}$/.test(d)) return d;
  return null;
}

const isEmail = v => typeof v === 'string' && v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());

function cleanName(value, label, { required = true } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new AppError(`${label} is required.`, 400);
    return null;
  }
  if (typeof value !== 'string') throw new AppError(`${label} is not valid.`, 400);
  const s = value.trim().replace(/\s+/g, ' ');
  if (s.length < 1 || s.length > 60) throw new AppError(`${label} must be 1 to 60 characters.`, 400);
  return s;
}

/** Reads body.amount as a number (the service checks cedis and pesewas). */
function readAmount(body) {
  const raw = body && body.amount;
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  if (!Number.isFinite(n)) throw new AppError('Enter an amount.', 400);
  return n;
}

/** A player row from the database, shaped the way the front end wants it (no secrets). */
function clientPlayer(p) {
  return {
    phone: p.phone_number,
    firstName: p.first_name,
    lastName: p.last_name,
    otherName: p.other_name,
    email: p.email,
    emailVerified: p.email_verified,
    profilePictureUrl: p.profile_picture_url,
    playerId: p.player_id,
    division: p.division,
    createdAt: p.created_at
  };
}

// What OTHER players may see about someone (never the phone number or email).
function publicPlayer(p) {
  return {
    playerId: p.player_id,
    // the Camel Engine is always shown as a computer
    name: p.is_engine ? p.first_name + ' (computer)' : p.first_name + ' ' + String(p.last_name || '').charAt(0).toUpperCase() + '.',
    ...(p.is_engine ? { isEngine: true } : {}),
    profilePictureUrl: p.profile_picture_url,
    division: p.division
  };
}

module.exports = { normalizePhone, isEmail, cleanName, readAmount, clientPlayer, publicPlayer };
