const router = require('express').Router();
const c = require('../controllers/wallet.controller');
const { requireAuth, requireVerifiedEmail } = require('../middleware/auth');
const { moneyLimiter } = require('../middleware/rateLimit');

router.use(requireAuth);
router.get('/', c.getWallet);
router.get('/deposit/:reference/status', c.depositStatus);
// Money can only move for players who have verified their email.
router.post('/deposit', moneyLimiter, requireVerifiedEmail, c.startDeposit);
router.post('/withdraw', moneyLimiter, requireVerifiedEmail, c.withdraw);

module.exports = router;
