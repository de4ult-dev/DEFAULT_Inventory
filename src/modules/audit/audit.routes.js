const express = require('express');
const router = express.Router();
const ctrl = require('./audit.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

// The audit log is SUPER_ADMIN only (asked for in Ahmed's message 55516829, relayed by main): a manager no longer reads it.
router.use(authMiddleware);
router.use(authorizeRoles('SUPER_ADMIN'));

router.get('/meta', ctrl.meta);
router.get('/export', require('../../shared/export/documents').auditLog);
router.get('/', ctrl.list);

module.exports = router;
