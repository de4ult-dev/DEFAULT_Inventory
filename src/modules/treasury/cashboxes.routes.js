const express = require('express');
const router = express.Router();
const ctrl = require('./cashboxes.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

const MANAGE_ROLES = ['SUPER_ADMIN', 'MANAGER'];
const MONEY_ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT'];
const LEDGER_ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'VIEWER'];

router.use(authMiddleware);

router.get('/', ctrl.list);
router.post('/', authorizeRoles(...MANAGE_ROLES), ctrl.create);
router.post('/transfer', authorizeRoles(...MONEY_ROLES), ctrl.transfer);
// A manual correction to a cashbox balance: SUPER_ADMIN and MANAGER only, reason required.
router.post('/:id/adjustments', authorizeRoles(...MANAGE_ROLES), ctrl.adjust);
// transfers list, detail and cancel (before '/:id')
router.get('/transfers', authorizeRoles(...LEDGER_ROLES), ctrl.transfers);
router.get('/transfers/:number', authorizeRoles(...LEDGER_ROLES), ctrl.transferOne);
router.post('/transfers/:number/cancel', authorizeRoles(...MANAGE_ROLES), ctrl.cancelTransfer);
// must come before '/:id'
router.get('/movements/:moveId', authorizeRoles(...LEDGER_ROLES), ctrl.movementDetail);
router.get('/:id', ctrl.getOne);
router.put('/:id', authorizeRoles(...MANAGE_ROLES), ctrl.update);
router.patch('/:id/status', authorizeRoles(...MANAGE_ROLES), ctrl.setStatus);
router.get('/:id/movements', authorizeRoles(...LEDGER_ROLES), ctrl.movements);
router.get('/:id/movements/export', authorizeRoles(...LEDGER_ROLES), require('../../shared/export/documents').cashboxMovements);

module.exports = router;
