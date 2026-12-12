const express = require('express');
const router = express.Router();
const c = require('../controllers/paystack.controller');

// express.raw keeps the exact bytes Paystack sent, which the signature check needs.
// This route must be mounted in server.js BEFORE express.json().
router.post('/webhook', express.raw({ type: '*/*', limit: '100kb' }), c.webhook);

module.exports = router;
