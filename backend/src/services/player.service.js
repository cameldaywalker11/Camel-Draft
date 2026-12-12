/*
 * player.service.js
 * Reads and updates a player's own profile.
 */
const db = require('../config/db');
const AppError = require('../utils/appError');

async function getPlayer(phone) {
  const { rows } = await db.query('select * from players where phone_number = $1', [phone]);
  if (!rows[0]) throw new AppError('Account not found.', 404);
  return rows[0];
}

async function updateNames(phone, { firstName, lastName, otherName }) {
  const { rows } = await db.query(
    `update players set first_name = $2, last_name = $3, other_name = $4
      where phone_number = $1 returning *`,
    [phone, firstName, lastName, otherName]
  );
  if (!rows[0]) throw new AppError('Account not found.', 404);
  return rows[0];
}

async function setProfilePicture(phone, url) {
  const { rows } = await db.query(
    'update players set profile_picture_url = $2 where phone_number = $1 returning *',
    [phone, url]
  );
  if (!rows[0]) throw new AppError('Account not found.', 404);
  return rows[0];
}

async function findByPlayerId(playerId) {
  const { rows } = await db.query('select * from players where player_id = $1', [playerId]);
  return rows[0] || null;
}

async function listDivisions() {
  const { rows } = await db.query('select level, name, matches_required, wins_required, auto_promote_top, promote_wins_slots, stay_slots from divisions order by level desc');
  return rows;
}

module.exports = { getPlayer, updateNames, setProfilePicture, findByPlayerId, listDivisions };
