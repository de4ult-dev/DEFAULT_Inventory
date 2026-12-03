const express = require('express');
const router = express.Router();
const ctrl = require('./stockOpenings.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

const READ_ROLES = ['SUPER_ADMIN', 'MANAGER', 'WAREHOUSE', 'ACCOUNTANT', 'VIEWER'];
const WRITE_ROLES = ['SUPER_ADMIN', 'MANAGER', 'WAREHOUSE'];

router.use(authMiddleware);

router.get('/', authorizeRoles(...READ_ROLES), ctrl.list);
router.get('/:id', authorizeRoles(...READ_ROLES), ctrl.getOne);
router.post('/', authorizeRoles(...WRITE_ROLES), ctrl.create);
router.put('/:id', authorizeRoles(...WRITE_ROLES), ctrl.update);
router.post('/:id/post', authorizeRoles(...WRITE_ROLES), ctrl.post);
router.post('/:id/discard', authorizeRoles(...WRITE_ROLES), ctrl.discard);
router.post('/:id/cancel', authorizeRoles('SUPER_ADMIN', 'MANAGER'), ctrl.cancel);

module.exports = router;
