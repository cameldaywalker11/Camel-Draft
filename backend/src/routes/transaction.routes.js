const router = require('express').Router();
const c = require('../controllers/transaction.controller');
const { requireAuth } = require('../middleware/auth');

router.get('/', requireAuth, c.list);

module.exports = router;
