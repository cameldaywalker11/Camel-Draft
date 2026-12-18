/*
 * event.controller.js
 *   GET    /api/events               open and running events, my place in them, and the last finished ones
 *   GET    /api/events/:id           one event: my zone's matches, the final stage, the podium
 *   POST   /api/events/:id/register  pay the entry fee from the wallet and join
 *   DELETE /api/events/:id/register  leave before the start and get the fee back
 */
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/appError');
const eventService = require('../services/event.service');

const idOf = req => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw new AppError('Event not found.', 404);
  return id;
};

const overview = asyncHandler(async (req, res) => res.json(await eventService.overview(req.user.phone)));
const detail = asyncHandler(async (req, res) => {
  const z = req.query.zone === undefined ? undefined : Number(req.query.zone);
  res.json({ event: await eventService.detail(req.user.phone, idOf(req), z) });
});
// GET /api/events/notices -> { notices: [{ id, title, body, kind, createdAt }] }  messages from the organiser (see npm run announce)
const notices = asyncHandler(async (req, res) => {
  const { rows } = await require('../config/db').query(
    `select id, title, body, kind, created_at from announcements where expires_at is null or expires_at > now() order by created_at desc, id desc limit 20`);
  res.json({ notices: rows.map(r => ({ id: Number(r.id), title: r.title, body: r.body, kind: r.kind, createdAt: r.created_at })) });
});
const register = asyncHandler(async (req, res) => {
  await eventService.register(req.user.phone, idOf(req), { engineOk: (req.body || {}).engineOk === true });
  res.status(201).json({ event: await eventService.detail(req.user.phone, idOf(req)) });
});
const unregister = asyncHandler(async (req, res) => {
  const r = await eventService.unregister(req.user.phone, idOf(req));
  res.json({ refunded: r.refunded });
});

module.exports = { notices, overview, detail, register, unregister };
