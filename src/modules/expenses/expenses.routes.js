const express = require('express');
const router = express.Router();
const ctrl = require('./expenses.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

const READ_ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'VIEWER'];
const WRITE_ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT'];
const MANAGE_ROLES = ['SUPER_ADMIN', 'MANAGER'];

// Raw file body for the receipt upload (5 MB). Other content types are left alone, so the body stays empty and the controller answers 400.
const rawFile = express.raw({ type: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'], limit: '5mb' });

router.use(authMiddleware);

// fixed paths first, before '/:id'
router.get('/categories', authorizeRoles(...READ_ROLES), ctrl.categories);
router.get('/categories/manage', authorizeRoles(...READ_ROLES), ctrl.categoriesManage);
router.post('/categories', authorizeRoles(...MANAGE_ROLES), ctrl.categoryCreate);
router.put('/categories/:code', authorizeRoles(...MANAGE_ROLES), ctrl.categoryUpdate);
router.patch('/categories/:code/status', authorizeRoles(...MANAGE_ROLES), ctrl.categoryStatus);
router.get('/summary', authorizeRoles(...READ_ROLES), ctrl.summary);
// The zakat panel's preview. Read-only, same roles as the rest of the expense screens.
router.get('/zakat-quote', authorizeRoles(...READ_ROLES), ctrl.zakatQuote);
router.get('/', authorizeRoles(...READ_ROLES), ctrl.list);
router.get('/:id', authorizeRoles(...READ_ROLES), ctrl.getOne);
router.post('/', authorizeRoles(...WRITE_ROLES), ctrl.create);
router.put('/:id', authorizeRoles(...WRITE_ROLES), ctrl.update);
router.post('/:id/receipt', authorizeRoles(...WRITE_ROLES), rawFile, ctrl.receiptUpload);
router.get('/:id/receipt', authorizeRoles(...READ_ROLES), ctrl.receiptDownload);
router.delete('/:id/receipt', authorizeRoles(...WRITE_ROLES), ctrl.receiptRemove);
router.post('/:id/approve', authorizeRoles(...MANAGE_ROLES), ctrl.approve);
router.post('/:id/reject', authorizeRoles(...MANAGE_ROLES), ctrl.reject);
router.post('/:id/cancel', authorizeRoles(...MANAGE_ROLES), ctrl.cancel);

module.exports = router;
