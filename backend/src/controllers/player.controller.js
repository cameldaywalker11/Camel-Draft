/*
 * player.controller.js
 * A player's own profile. Everything works on req.user.phone (from the login token).
 */
const { leagueConfig } = require('../config/league');
const asyncHandler = require('../utils/asyncHandler');
const { cleanName, clientPlayer, publicPlayer } = require('../utils/validate');
const AppError = require('../utils/appError');
const playerService = require('../services/player.service');
const profileService = require('../services/profile.service');
const pinService = require('../services/pin.service');
const storage = require('../services/storage.service');

// GET /api/players/online  -> { online: 17 }   players online now (connected players plus the system players)
const online = asyncHandler(async (req, res) => {
  res.json({ online: await require('../game/gameManager').onlinePlayers() });
});

// GET /api/players/me
const getProfile = asyncHandler(async (req, res) => {
  res.json({ player: clientPlayer(await playerService.getPlayer(req.user.phone)) });
});

// PATCH /api/players/me  { firstName, lastName, otherName? }
// The phone number and email cannot be changed here.
const updateProfile = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const player = await playerService.updateNames(req.user.phone, {
    firstName: cleanName(b.firstName, 'First name'),
    lastName: cleanName(b.lastName, 'Last name'),
    otherName: cleanName(b.otherName, 'Other name', { required: false })
  });
  res.json({ player: clientPlayer(player) });
});

// PUT /api/players/me/picture  { image }   a new profile photo as a data URL (JPG, PNG or WebP)
const setPicture = asyncHandler(async (req, res) => {
  const image = storage.parseImage((req.body || {}).image);
  const before = (await playerService.getPlayer(req.user.phone)).profile_picture_url;
  const url = await storage.uploadProfilePicture(image);
  const player = await playerService.setProfilePicture(req.user.phone, url);
  if (before) await storage.deleteByUrl(before);          // remove the old photo
  res.json({ player: clientPlayer(player) });
});

// POST /api/players/me/pin  { oldPin, newPin }
const changePin = asyncHandler(async (req, res) => {
  const b = req.body || {};
  await pinService.changePin(req.user.phone, String(b.oldPin || ''), b.newPin);
  res.json({ message: 'Your PIN has been changed.' });
});

// GET /api/players/search?playerId=12345678
// Finds another player by their ID (to play 1v1). Returns only public details.
const searchByPlayerId = asyncHandler(async (req, res) => {
  const id = String(req.query.playerId || '').replace(/\s/g, '');
  if (!/^[1-9]\d{7}$/.test(id)) throw new AppError('A player ID has 8 digits.', 400);
  const me = await playerService.getPlayer(req.user.phone);
  if (me.player_id === id) throw new AppError('That is your own player ID.', 400);
  const found = await playerService.findByPlayerId(id);
  if (!found) throw new AppError('No player found with that ID.', 404);
  res.json({ player: publicPlayer(found), profile: await profileService.profileOf(found.phone_number) });
});

// GET /api/players/me/matches?page=1   my own history of every game
const myMatches = asyncHandler(async (req, res) => {
  res.json(await profileService.history(req.user.phone, Number(req.query.page) || 1, Number(req.query.limit) || 20));
});

// GET /api/players/divisions   the division ladder and its rules
const listDivisions = asyncHandler(async (req, res) => {
  const league = leagueConfig();
  const rows = await playerService.listDivisions();
  res.json({ divisions: rows.map(d => ({ level: d.level, name: d.name, windowMatches: d.matches_required, winsRequired: d.wins_required, autoPromoteTop: d.auto_promote_top, winsSlots: d.promote_wins_slots, staySlots: d.stay_slots,
    league: d.level <= 3 ? { size: league.size, promote: league.promote, relegate: league.relegate } : null })) });
});

module.exports = { online, getProfile, updateProfile, setPicture, changePin, searchByPlayerId, listDivisions, myMatches };
