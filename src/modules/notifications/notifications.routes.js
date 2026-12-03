const express = require('express');
const router = express.Router();
const ctrl = require('./notifications.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

router.use(authMiddleware);

// Every signed-in user sees only their own notifications.
router.get('/', ctrl.list);
router.get('/unread-count', ctrl.unreadCount);
router.post('/refresh', authorizeRoles('SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'WAREHOUSE'), ctrl.refresh);
router.post('/read-all', ctrl.markAllRead);
router.post('/:id/read', ctrl.markRead);

module.exports = router;
