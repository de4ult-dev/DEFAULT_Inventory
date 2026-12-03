const express = require('express');
const router = express.Router();
const ctrl = require('./transfers.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

const WRITE_ROLES = ['SUPER_ADMIN', 'MANAGER', 'SALES', 'WAREHOUSE'];

router.use(authMiddleware);

router.get('/', ctrl.list);
router.get('/:id/export', require('../../shared/export/documents').transfer);
router.get('/:id', ctrl.getOne);
router.post('/', authorizeRoles(...WRITE_ROLES), ctrl.create);
router.post('/:id/complete', authorizeRoles(...WRITE_ROLES), ctrl.complete);
router.post('/:id/cancel', authorizeRoles('SUPER_ADMIN', 'MANAGER'), ctrl.cancel);

module.exports = router;
