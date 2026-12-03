const express = require('express');
const router = express.Router();
const ctrl = require('./customers.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

const WRITE_ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'SALES'];

router.use(authMiddleware);

router.get('/', ctrl.list);
router.get('/summary', ctrl.summary);
router.get('/:id', ctrl.getOne);
router.get('/:id/statement', ctrl.statement);
router.get('/:id/statement/export', require('../../shared/export/documents').customerStatement);
router.post('/', authorizeRoles(...WRITE_ROLES), ctrl.create);
router.put('/:id', authorizeRoles(...WRITE_ROLES), ctrl.update);
router.patch('/:id/status', authorizeRoles(...WRITE_ROLES), ctrl.setStatus);

module.exports = router;
