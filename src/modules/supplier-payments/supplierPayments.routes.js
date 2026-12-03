const express = require('express');
const router = express.Router();
const ctrl = require('./supplierPayments.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

router.use(authMiddleware);

router.get('/', authorizeRoles('SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'VIEWER'), ctrl.list);
router.get('/:id/export', authorizeRoles('SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'VIEWER'), require('../../shared/export/documents').supplierPayment);
router.get('/:id', authorizeRoles('SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'VIEWER'), ctrl.getOne);
router.post('/', authorizeRoles('SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT'), ctrl.create);
router.post('/apply-credit', authorizeRoles('SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT'), ctrl.applyCredit);
router.post('/:id/cancel', authorizeRoles('SUPER_ADMIN', 'MANAGER'), ctrl.cancel);

module.exports = router;
