const express = require('express');
const router = express.Router();
const ctrl = require('./audit.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

router.use(authMiddleware);
router.use(authorizeRoles('SUPER_ADMIN', 'MANAGER'));

router.get('/meta', ctrl.meta);
router.get('/', ctrl.list);

module.exports = router;
