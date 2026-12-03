const express = require('express');
const router = express.Router();
const ctrl = require('./containers.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

const WRITE_ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT'];
const RECEIVE_ROLES = ['SUPER_ADMIN', 'MANAGER', 'WAREHOUSE'];

router.use(authMiddleware);

router.get('/stats', ctrl.stats);
router.get('/', ctrl.list);
router.get('/:id/export', require('../../shared/export/documents').container);
router.get('/:id', ctrl.getOne);
router.post('/', authorizeRoles(...WRITE_ROLES), ctrl.create);
router.patch('/:id/shipment-status', authorizeRoles(...WRITE_ROLES, 'WAREHOUSE'), ctrl.setShipmentStatus);
router.post('/:id/receive', authorizeRoles(...RECEIVE_ROLES), ctrl.receive);
router.post('/:id/cancel', authorizeRoles(...WRITE_ROLES), ctrl.cancel);

module.exports = router;
