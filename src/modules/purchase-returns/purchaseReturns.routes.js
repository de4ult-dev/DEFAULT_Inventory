const express = require('express');
const router = express.Router();
const ctrl = require('./purchaseReturns.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

const WRITE_ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT'];
const READ_ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'WAREHOUSE', 'VIEWER'];

router.use(authMiddleware);

// Fixed paths first, so "drafts" and "sources" are never read as a return id.
router.get('/drafts', authorizeRoles(...READ_ROLES), ctrl.drafts.list);
router.post('/drafts', authorizeRoles(...WRITE_ROLES), ctrl.drafts.create);
router.get('/drafts/:id', authorizeRoles(...READ_ROLES), ctrl.drafts.getOne);
router.put('/drafts/:id', authorizeRoles(...WRITE_ROLES), ctrl.drafts.update);
router.post('/drafts/:id/post', authorizeRoles(...WRITE_ROLES), ctrl.drafts.post);
router.post('/drafts/:id/discard', authorizeRoles(...WRITE_ROLES), ctrl.drafts.discard);

router.get('/sources', authorizeRoles(...READ_ROLES), ctrl.sources);
router.get('/sources/:id', authorizeRoles(...READ_ROLES), ctrl.returnable);

router.get('/', authorizeRoles(...READ_ROLES), ctrl.list);
router.post('/', authorizeRoles(...WRITE_ROLES), ctrl.create);
router.get('/:id/export', authorizeRoles(...READ_ROLES), require('../../shared/export/documents').purchaseReturn);
router.get('/:id', authorizeRoles(...READ_ROLES), ctrl.getOne);
router.post('/:id/cancel', authorizeRoles(...WRITE_ROLES), ctrl.cancel);

module.exports = router;
