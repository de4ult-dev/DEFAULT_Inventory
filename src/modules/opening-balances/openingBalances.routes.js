const express = require('express');
const router = express.Router();
const ctrl = require('./openingBalances.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

router.use(authMiddleware);

router.get('/', authorizeRoles('SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'VIEWER'), ctrl.list);
router.get('/status', authorizeRoles('SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'VIEWER'), ctrl.status);
router.get('/:id', authorizeRoles('SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'VIEWER'), ctrl.getOne);
router.post('/', authorizeRoles('SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT'), ctrl.create);
router.post('/:id/cancel', authorizeRoles('SUPER_ADMIN', 'MANAGER'), ctrl.cancel);

module.exports = router;
