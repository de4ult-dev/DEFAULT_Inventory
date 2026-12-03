const express = require('express');
const router = express.Router();
const ctrl = require('./returns.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

router.use(authMiddleware);

const RETURN_ROLES = ['SUPER_ADMIN', 'MANAGER', 'SALES'];

// Drafts first, so "drafts" is never read as a return id.
router.get('/drafts', ctrl.drafts.list);
router.post('/drafts', authorizeRoles(...RETURN_ROLES), ctrl.drafts.create);
router.get('/drafts/:id', ctrl.drafts.getOne);
router.put('/drafts/:id', authorizeRoles(...RETURN_ROLES), ctrl.drafts.update);
router.post('/drafts/:id/post', authorizeRoles(...RETURN_ROLES), ctrl.drafts.post);
router.post('/drafts/:id/discard', authorizeRoles(...RETURN_ROLES), ctrl.drafts.discard);

router.get('/', ctrl.list);
router.get('/:id/export', require('../../shared/export/documents').returnInvoice);
router.get('/:id', ctrl.getOne);
router.post('/', authorizeRoles('SUPER_ADMIN', 'MANAGER', 'SALES'), ctrl.create);
router.post('/:id/cancel', authorizeRoles('SUPER_ADMIN', 'MANAGER'), ctrl.cancel);

module.exports = router;
