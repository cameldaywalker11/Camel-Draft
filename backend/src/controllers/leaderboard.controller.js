/*
 * leaderboard.controller.js
 * GET /api/leaderboard?division=3
 *   -> { division, players: [{ rank, playerId, name, profilePictureUrl, division, wins, played, avgMoveSeconds,
 *                              zone: 'top_rank' | 'wins' | 'stay' | 'eliminated' }],
 *        me: { division, rank, zone, total, played, wins } }
 * Without ?division it shows the player's own division. Only public details are shown.
 */
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/appError');
const matchService = require('../services/match.service');
const playerService = require('../services/player.service');

const list = asyncHandler(async (req, res) => {
  const mine = (await playerService.getPlayer(req.user.phone)).division;
  const level = req.query.division === undefined ? mine : Number(req.query.division);
  if (!Number.isInteger(level) || level < 1 || level > 10) throw new AppError('Choose a division from 1 to 10.', 400);
  const [players, standing] = await Promise.all([matchService.leaderboard(level, 100), matchService.myStanding(req.user.phone, mine)]);
  res.json({ division: level, myDivision: mine, players, me: standing });
});

// GET /api/leaderboard/tops -> { tops: [{ division, players: [top 3] }] }  the best players of every division
const tops = asyncHandler(async (req, res) => res.json({ tops: await matchService.tops(3) }));

module.exports = { list, tops };
