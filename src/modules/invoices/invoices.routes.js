const express = require('express');
const router = express.Router();
const ctrl = require('./invoices.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

const WRITE_ROLES = ['SUPER_ADMIN', 'MANAGER', 'SALES'];

router.use(authMiddleware);

// Drafts first, so "drafts" is never read as an invoice id.
router.get('/drafts', ctrl.drafts.list);
router.post('/drafts', authorizeRoles(...WRITE_ROLES), ctrl.drafts.create);
router.get('/drafts/:id', ctrl.drafts.getOne);
router.put('/drafts/:id', authorizeRoles(...WRITE_ROLES), ctrl.drafts.update);
router.post('/drafts/:id/post', authorizeRoles(...WRITE_ROLES), ctrl.drafts.post);
router.post('/drafts/:id/discard', authorizeRoles(...WRITE_ROLES), ctrl.drafts.discard);

router.get('/', ctrl.list);
router.get('/:id/export', ctrl.exportOne);
router.get('/:id', ctrl.getOne);
router.post('/', authorizeRoles(...WRITE_ROLES), ctrl.create);
router.post('/:id/cancel', authorizeRoles('SUPER_ADMIN', 'MANAGER'), ctrl.cancel);

module.exports = router;
