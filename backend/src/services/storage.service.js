/*
 * storage.service.js
 * Profile pictures: checks an uploaded image and saves the file.
 *
 * Where the file goes:
 *  - Supabase Storage, when SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are in .env.
 *    Create a PUBLIC bucket in Supabase (Storage -> New bucket) named like SUPABASE_BUCKET
 *    (default "profile-pictures").
 *  - Otherwise, while developing, the file is saved in backend/uploads/profile-pictures
 *    and served by server.js. (Not allowed when NODE_ENV is "production".)
 *
 * Only the link to the picture is saved in the database (players.profile_picture_url).
 */
const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');
const AppError = require('../utils/appError');

const MAX_BYTES = 150 * 1024;        // the page shrinks photos to about 30 KB, so this is generous
const TYPES = {
  'image/jpeg': { ext: 'jpg',  magic: b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/png':  { ext: 'png',  magic: b => b[0] === 0x89 && b.slice(1, 4).toString() === 'PNG' },
  'image/webp': { ext: 'webp', magic: b => b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP' }
};
const UPLOAD_DIR = path.join(__dirname, '..', '..', 'uploads', 'profile-pictures');

/**
 * Turns "data:image/jpeg;base64,...." into { buffer, contentType, ext }.
 * Throws a 400 error if it is not a real, small JPEG, PNG or WebP picture.
 * The real file type is read from the first bytes, not trusted from the browser.
 */
function parseImage(dataUrl) {
  if (typeof dataUrl !== 'string' || dataUrl.length > Math.ceil(MAX_BYTES * 1.4) + 100) {
    throw new AppError('The photo is missing or too big. Choose a smaller one.', 400);
  }
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!m) throw new AppError('The photo must be a JPG, PNG or WebP picture.', 400);
  const buffer = Buffer.from(m[2], 'base64');
  const type = TYPES[m[1]];
  if (buffer.length === 0 || buffer.length > MAX_BYTES) throw new AppError('The photo is too big. Choose a smaller one.', 400);
  if (!type.magic(buffer)) throw new AppError('That file is not a valid picture.', 400);
  return { buffer, contentType: m[1], ext: type.ext };
}

const supabaseConfigured = () => !!(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
const bucket = () => process.env.SUPABASE_BUCKET || 'profile-pictures';

/** Saves a checked image and returns the link to it. File names are random, so no phone number is exposed. */
async function uploadProfilePicture({ buffer, contentType, ext }) {
  const name = `${crypto.randomUUID()}.${ext}`;

  if (supabaseConfigured()) {
    const base = process.env.SUPABASE_URL.replace(/\/$/, '');
    let res;
    try {
      res = await fetch(`${base}/storage/v1/object/${bucket()}/${name}`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + process.env.SUPABASE_SERVICE_ROLE_KEY,
          apikey: process.env.SUPABASE_SERVICE_ROLE_KEY,
          'Content-Type': contentType,
          'x-upsert': 'false'
        },
        body: buffer
      });
    } catch (err) {
      throw new AppError('We could not save your photo. Please try again.', 502);
    }
    if (!res.ok) {
      console.error('Supabase Storage error:', res.status, await res.text().catch(() => ''));
      throw new AppError('We could not save your photo. Please try again.', 502);
    }
    return `${base}/storage/v1/object/public/${bucket()}/${name}`;
  }

  if (process.env.NODE_ENV === 'production') throw new AppError('Photo storage is not set up. Please try again later.', 500);
  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  await fs.writeFile(path.join(UPLOAD_DIR, name), buffer);
  const backendUrl = (process.env.BACKEND_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, '');
  return `${backendUrl}/uploads/profile-pictures/${name}`;
}

/** Best-effort clean up of a picture that is no longer needed. Never throws. */
async function deleteByUrl(url) {
  try {
    const name = String(url).split('/').pop();
    if (!/^[0-9a-f-]{36}\.(jpg|png|webp)$/.test(name)) return;
    if (supabaseConfigured()) {
      const base = process.env.SUPABASE_URL.replace(/\/$/, '');
      await fetch(`${base}/storage/v1/object/${bucket()}/${name}`, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer ' + process.env.SUPABASE_SERVICE_ROLE_KEY, apikey: process.env.SUPABASE_SERVICE_ROLE_KEY }
      });
    } else {
      await fs.unlink(path.join(UPLOAD_DIR, name));
    }
  } catch (err) { /* ignore */ }
}

module.exports = { parseImage, uploadProfilePicture, deleteByUrl, MAX_BYTES };
