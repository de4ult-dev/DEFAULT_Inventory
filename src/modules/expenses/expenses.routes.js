const express = require('express');
const router = express.Router();
const ctrl = require('./expenses.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

const READ_ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'VIEWER'];
const WRITE_ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT'];

router.use(authMiddleware);

router.get('/categories', authorizeRoles(...READ_ROLES), ctrl.categories);
router.get('/', authorizeRoles(...READ_ROLES), ctrl.list);
router.get('/:id', authorizeRoles(...READ_ROLES), ctrl.getOne);
router.post('/', authorizeRoles(...WRITE_ROLES), ctrl.create);
router.post('/:id/cancel', authorizeRoles('SUPER_ADMIN', 'MANAGER'), ctrl.cancel);

module.exports = router;
