const router = require('express').Router();
const c = require('../controllers/auth.controller');
const { requireAuth } = require('../middleware/auth');
const { registerLimiter, loginLimiter, codeLimiter, verifyLimiter } = require('../middleware/rateLimit');

// Sign-up: start -> (resend) -> verify. Nothing is saved until verify succeeds.
router.post('/signup/start', registerLimiter, c.signupStart);
router.post('/signup/resend', codeLimiter, c.signupResend);
router.post('/signup/verify', verifyLimiter, c.signupVerify);

router.post('/login', loginLimiter, c.login);
router.get('/me', requireAuth, c.me);

module.exports = router;
