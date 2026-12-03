const express = require('express');
const router = express.Router();
const { ask, conversations, conversationOne, conversationRemove, suggestions } = require('./chat.controller');
const { authMiddleware } = require('../../shared/middlewares/auth.middleware');

// fixed paths before the id
router.get('/suggestions', authMiddleware, suggestions);
router.get('/conversations', authMiddleware, conversations);
router.get('/conversations/:id', authMiddleware, conversationOne);
router.delete('/conversations/:id', authMiddleware, conversationRemove);
router.post('/', authMiddleware, ask);

module.exports = router;
