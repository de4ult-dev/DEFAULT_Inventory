const express = require('express');
const router = express.Router();
const ctrl = require('./warehouses.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

const WRITE_ROLES = ['SUPER_ADMIN', 'MANAGER', 'WAREHOUSE'];

router.use(authMiddleware);

router.get('/', ctrl.list);
router.post('/', authorizeRoles(...WRITE_ROLES), ctrl.create);
router.get('/:id', ctrl.getOne);
router.put('/:id', authorizeRoles(...WRITE_ROLES), ctrl.update);
router.patch('/:id/status', authorizeRoles('SUPER_ADMIN', 'MANAGER'), ctrl.setStatus);
router.get('/:id/stock', ctrl.stock);
router.get('/:id/stock/export', require('../../shared/export/documents').warehouseStock);
router.get('/:id/movements', ctrl.movements);

module.exports = router;
