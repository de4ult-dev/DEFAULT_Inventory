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
// must come before '/:id'
router.get('/movements/:moveId', authorizeRoles(...LEDGER_ROLES), ctrl.movementDetail);
router.get('/:id', ctrl.getOne);
router.put('/:id', authorizeRoles(...MANAGE_ROLES), ctrl.update);
router.patch('/:id/status', authorizeRoles(...MANAGE_ROLES), ctrl.setStatus);
router.get('/:id/movements', authorizeRoles(...LEDGER_ROLES), ctrl.movements);

module.exports = router;
