const express = require('express');
const router = express.Router();
const ctrl = require('./returns.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

router.use(authMiddleware);

router.get('/', ctrl.list);
router.get('/:id', ctrl.getOne);
router.post('/', authorizeRoles('SUPER_ADMIN', 'MANAGER', 'SALES'), ctrl.create);

module.exports = router;
