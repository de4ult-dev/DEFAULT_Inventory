const express = require('express');
const router = express.Router();
  const { signup, login, me, changePassword, forgotPassword, resendReset, passwordRules, resetPassword } = require('./auth.controller');
const { authMiddleware } = require('../../shared/middlewares/auth.middleware');

router.post('/signup', signup);
router.post('/login', login);
router.post('/forgot-password', forgotPassword);
router.post('/resend-reset', resendReset);
router.get('/password-rules', passwordRules);
router.post('/reset-password', resetPassword);

router.post('/change-password', authMiddleware, changePassword);
router.get('/me', authMiddleware, me);

module.exports = router;