const router = require('express').Router();
const c = require('../controllers/trophy.controller');
const { requireAuth } = require('../middleware/auth');

router.get('/', requireAuth, c.listMine);

module.exports = router;
