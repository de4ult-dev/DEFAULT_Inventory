const express = require('express');
const router = express.Router();
const ctrl = require('./dashboard.controller');
const { authMiddleware } = require('../../shared/middlewares/auth.middleware');

router.use(authMiddleware);

router.get('/', ctrl.overview);   // everything the Dashboard page shows
router.get('/summary', ctrl.summary); // existing financial summary (cash, balances, expenses...)

module.exports = router;
