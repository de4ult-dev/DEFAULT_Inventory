const express = require('express');
const router = express.Router();
const ctrl = require('./shares.controller');
const { authMiddleware } = require('../../shared/middlewares/auth.middleware');

// The only route without a login: the secret in the link is the key.
router.get('/public/:token', ctrl.open);

router.use(authMiddleware);
router.get('/', ctrl.list);
router.post('/', ctrl.create);
router.post('/:id/revoke', ctrl.revoke);

module.exports = router;
