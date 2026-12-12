/*
 * trophy.controller.js
 * A player's own trophies. Trophies are only ever created by the server
 * (when a game is won), so there is no route for a player to add one.
 */
const db = require('../config/db');
const asyncHandler = require('../utils/asyncHandler');

// GET /api/trophies
const listMine = asyncHandler(async (req, res) => {
  const { rows } = await db.query(
    `select id, trophy_name, amount, currency, awarded_at
       from trophies where phone_number = $1 order by awarded_at desc, id desc`,
    [req.user.phone]
  );
  const trophies = rows.map(r => ({
    id: r.id, name: r.trophy_name, amount: Number(r.amount), currency: r.currency, awardedAt: r.awarded_at
  }));
  res.json({ trophies, totalAmount: trophies.reduce((sum, t) => sum + t.amount, 0) });
});

module.exports = { listMine };
