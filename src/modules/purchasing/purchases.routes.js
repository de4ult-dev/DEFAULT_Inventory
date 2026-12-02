const express = require('express');
const router = express.Router();
const ctrl = require('./purchases.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

const READ_ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'WAREHOUSE', 'VIEWER'];
const WRITE_ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT'];

router.use(authMiddleware);

router.get('/', authorizeRoles(...READ_ROLES), ctrl.list);
router.post('/local', authorizeRoles(...WRITE_ROLES), ctrl.createLocal);
router.post('/damaged-replacement', authorizeRoles(...WRITE_ROLES, 'WAREHOUSE'), ctrl.replaceDamaged);
router.get('/:id', authorizeRoles(...READ_ROLES), ctrl.getOne);
router.post('/:id/receive', authorizeRoles(...WRITE_ROLES, 'WAREHOUSE'), ctrl.receiveLocal);
router.post('/:id/cancel', authorizeRoles(...WRITE_ROLES), ctrl.cancelLocal);

module.exports = router;
