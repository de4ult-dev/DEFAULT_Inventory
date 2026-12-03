const express = require('express');
const router = express.Router();
const ctrl = require('./exchanges.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

const WRITE_ROLES = ['SUPER_ADMIN', 'MANAGER', 'SALES', 'WAREHOUSE'];

router.use(authMiddleware);

router.get('/', ctrl.list);
// Drafts first, so "drafts" is never read as an exchange id.
router.get('/drafts', ctrl.drafts.list);
router.post('/drafts', authorizeRoles(...WRITE_ROLES), ctrl.drafts.create);
router.get('/drafts/:id', ctrl.drafts.getOne);
router.put('/drafts/:id', authorizeRoles(...WRITE_ROLES), ctrl.drafts.update);
router.post('/drafts/:id/post', authorizeRoles(...WRITE_ROLES), ctrl.drafts.post);
router.post('/drafts/:id/discard', authorizeRoles(...WRITE_ROLES), ctrl.drafts.discard);
router.get('/:id/export', require('../../shared/export/documents').exchange);
router.get('/:id', ctrl.getOne);
router.post('/', authorizeRoles(...WRITE_ROLES), ctrl.create);
router.post('/:id/complete', authorizeRoles('SUPER_ADMIN', 'MANAGER', 'WAREHOUSE'), ctrl.complete);
router.post('/:id/cancel', authorizeRoles('SUPER_ADMIN', 'MANAGER'), ctrl.cancel);

module.exports = router;
