const express = require('express');
const router = express.Router();
const { ask } = require('./chat.controller');
const { authMiddleware } = require('../../shared/middlewares/auth.middleware');

router.post('/', authMiddleware, ask);

module.exports = router;
