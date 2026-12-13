const router = require('express').Router();
const c = require('../controllers/event.controller');
const { requireAuth } = require('../middleware/auth');
const { moneyLimiter } = require('../middleware/rateLimit');

router.use(requireAuth);
router.get('/', c.overview);
router.get('/notices', c.notices);   // must stay above '/:id'
router.get('/:id', c.detail);
router.post('/:id/register', moneyLimiter, c.register);
router.delete('/:id/register', moneyLimiter, c.unregister);

module.exports = router;
