const router = require('express').Router();
const c = require('../controllers/player.controller');
const { requireAuth } = require('../middleware/auth');
const { verifyLimiter, moneyLimiter } = require('../middleware/rateLimit');

router.use(requireAuth);
router.get('/me', c.getProfile);
router.get('/online', c.online);
router.get('/system-worth', require('../controllers/systemworth.controller'));
router.get('/me/matches', c.myMatches);
router.get('/search', moneyLimiter, c.searchByPlayerId);
router.get('/divisions', c.listDivisions);
router.patch('/me', c.updateProfile);
router.put('/me/picture', c.setPicture);
router.post('/me/pin', verifyLimiter, c.changePin);

module.exports = router;
