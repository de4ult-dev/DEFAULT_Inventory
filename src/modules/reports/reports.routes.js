const express = require('express');
const router = express.Router();
const ctrl = require('./reports.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

router.use(authMiddleware);
router.use(authorizeRoles('SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'VIEWER', 'CONTROLLER'));

const documents = require('../../shared/export/documents');

router.get('/', ctrl.catalog);
// The PDF and Excel behind each card of the Reports screen. Same handlers, so paper matches screen.
router.get('/sales/export', documents.salesReport);
router.get('/expenses/export', documents.expensesReport);
router.get('/party-balances/export', documents.partyBalancesReport);
router.get('/inventory-valuation/export', documents.inventoryValuationReport);
router.get('/cashbox-movements/export', documents.cashboxMovementsReport);
router.get('/cashbox-movements', ctrl.cashboxMovements);
router.get('/sales', ctrl.sales);
router.get('/expenses', ctrl.expenses);
router.get('/collections', ctrl.collections);
router.get('/party-balances', ctrl.partyBalances);
router.get('/debts-aging', ctrl.debtsAging);
router.get('/inventory-valuation', ctrl.inventoryValuation);

module.exports = router;
