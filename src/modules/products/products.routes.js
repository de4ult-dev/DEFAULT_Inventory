const express = require('express');
const router = express.Router();
const ctrl = require('./products.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

const WRITE_ROLES = ['SUPER_ADMIN', 'MANAGER', 'WAREHOUSE'];

router.use(authMiddleware);

// الثابتة لازم قبل /:id
router.get('/stats', ctrl.stats);
router.get('/categories', ctrl.categories);
router.get('/stock-summary', ctrl.stockSummary);

router.get('/', ctrl.list);
router.get('/:id', ctrl.getOne);
router.get('/:id/ledger', ctrl.ledger);
router.post('/', authorizeRoles(...WRITE_ROLES), ctrl.create);
router.put('/:id', authorizeRoles(...WRITE_ROLES), ctrl.update);
router.patch('/:id/status', authorizeRoles(...WRITE_ROLES), ctrl.setStatus);

module.exports = router;
