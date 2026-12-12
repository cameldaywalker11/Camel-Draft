const router = require('express').Router();
const c = require('../controllers/leaderboard.controller');
const { requireAuth } = require('../middleware/auth');

router.use(requireAuth);
router.get('/', c.list);

module.exports = router;
