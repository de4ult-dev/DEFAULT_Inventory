const express = require('express');
const router = express.Router();
const ctrl = require('./proformas.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

const WRITE_ROLES = ['SUPER_ADMIN', 'MANAGER', 'SALES'];

router.use(authMiddleware);

router.get('/', ctrl.list);
router.get('/:id', ctrl.getOne);
router.post('/', authorizeRoles(...WRITE_ROLES), ctrl.create);
router.put('/:id', authorizeRoles(...WRITE_ROLES), ctrl.update);
router.post('/:id/cancel', authorizeRoles(...WRITE_ROLES), ctrl.cancel);
router.post('/:id/convert', authorizeRoles(...WRITE_ROLES), ctrl.convert);

module.exports = router;
