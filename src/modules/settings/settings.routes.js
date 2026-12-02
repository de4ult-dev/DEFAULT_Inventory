const express = require('express');
const router = express.Router();
const ctrl = require('./settings.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

router.use(authMiddleware);

router.get('/', ctrl.get);
router.put('/', authorizeRoles('SUPER_ADMIN'), ctrl.update);

module.exports = router;
