const express = require('express');
const router = express.Router();
const ctrl = require('./collections.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

const WRITE_ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'SALES'];

router.use(authMiddleware);

router.get('/', ctrl.list);
router.get('/:id/export', require('../../shared/export/documents').collection);
router.get('/:id', ctrl.getOne);
router.post('/', authorizeRoles(...WRITE_ROLES), ctrl.create);
router.post('/:id/cancel', authorizeRoles('SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT'), ctrl.cancel);

module.exports = router;
