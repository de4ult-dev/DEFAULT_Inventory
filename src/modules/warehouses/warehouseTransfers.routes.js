const express = require('express');
const router = express.Router();
const ctrl = require('./warehouseTransfers.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

const WRITE_ROLES = ['SUPER_ADMIN', 'MANAGER', 'WAREHOUSE'];

router.use(authMiddleware);
router.get('/', ctrl.list);
router.get('/:id', ctrl.getOne);
router.post('/', authorizeRoles(...WRITE_ROLES), ctrl.create);
router.post('/:id/receive', authorizeRoles(...WRITE_ROLES), ctrl.receive);
router.post('/:id/cancel', authorizeRoles(...WRITE_ROLES), ctrl.cancel);
// Write-off or "found" needs a manager.
router.post('/:id/differences/resolve', authorizeRoles('SUPER_ADMIN', 'MANAGER'), ctrl.resolve);

module.exports = router;
