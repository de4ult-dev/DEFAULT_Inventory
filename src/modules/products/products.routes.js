const express = require('express');
const router = express.Router();
const ctrl = require('./products.controller');
const { authMiddleware, authorizeRoles } = require('../../shared/middlewares/auth.middleware');

const WRITE_ROLES = ['SUPER_ADMIN', 'MANAGER', 'WAREHOUSE'];

router.use(authMiddleware);

// A raw image body for the product picture (5 MB). Any other content type is left alone, so the body stays
// empty and the controller answers 400.
const rawImage = express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '5mb' });

// الثابتة لازم قبل /:id
router.get('/stats', ctrl.stats);
router.get('/categories', ctrl.categories);
router.get('/stock-summary', ctrl.stockSummary);
router.get('/barcode/:code', ctrl.byBarcode);
// The list page's print/export, with the same filters as GET /api/products.
router.get('/export', require('../../shared/export/documents').productList);

router.get('/', ctrl.list);
router.get('/:id', ctrl.getOne);
router.get('/:id/ledger', ctrl.ledger);
router.post('/', authorizeRoles(...WRITE_ROLES), ctrl.create);
router.put('/:id', authorizeRoles(...WRITE_ROLES), ctrl.update);
router.patch('/:id/status', authorizeRoles(...WRITE_ROLES), ctrl.setStatus);
router.delete('/:id', authorizeRoles('SUPER_ADMIN', 'MANAGER'), ctrl.remove);
router.post('/:id/image', authorizeRoles(...WRITE_ROLES), rawImage, ctrl.imageUpload);
router.get('/:id/image', ctrl.imageDownload);
router.delete('/:id/image', authorizeRoles(...WRITE_ROLES), ctrl.imageRemove);

module.exports = router;
