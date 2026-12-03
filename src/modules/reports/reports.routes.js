const express = require('express');
const router = express.Router();
const ctrl = require('./reports.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

router.use(authMiddleware);
router.use(authorizeRoles('SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'VIEWER', 'CONTROLLER'));

router.get('/', ctrl.catalog);
router.get('/cashbox-movements', ctrl.cashboxMovements);
router.get('/sales', ctrl.sales);
router.get('/expenses', ctrl.expenses);
router.get('/collections', ctrl.collections);
router.get('/party-balances', ctrl.partyBalances);
router.get('/debts-aging', ctrl.debtsAging);
router.get('/inventory-valuation', ctrl.inventoryValuation);

module.exports = router;
