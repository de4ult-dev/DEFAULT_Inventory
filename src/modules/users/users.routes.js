const express = require('express');
const router = express.Router();
const ctrl = require('./users.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

router.use(authMiddleware);

// Reading: SUPER_ADMIN and MANAGER. Changing users: SUPER_ADMIN only.
router.get('/roles', authorizeRoles('SUPER_ADMIN', 'MANAGER'), ctrl.roles);
router.get('/', authorizeRoles('SUPER_ADMIN', 'MANAGER'), ctrl.list);
router.get('/permissions/matrix', authorizeRoles('SUPER_ADMIN', 'MANAGER'), ctrl.matrix);
router.get('/:id', authorizeRoles('SUPER_ADMIN', 'MANAGER'), ctrl.get);
router.post('/', authorizeRoles('SUPER_ADMIN'), ctrl.create);
router.patch('/:id', authorizeRoles('SUPER_ADMIN'), ctrl.update);
router.post('/:id/reset-password', authorizeRoles('SUPER_ADMIN'), ctrl.resetPassword);
router.post('/:id/unlock', authorizeRoles('SUPER_ADMIN'), ctrl.unlock);
router.post('/:id/sign-out-all', authorizeRoles('SUPER_ADMIN'), ctrl.signOutAll);

module.exports = router;
