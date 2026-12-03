const mongoose = require('mongoose');
const PurchaseOrder = require('./purchaseOrder');
const {
  createLocalPurchase,
  receiveLocalPurchaseDraft,
  cancelLocalPurchaseDraft,
  replaceDamagedGoodsFromSupplier,
} = require('./purchasing.service');
const { toDecimal } = require('../../shared/utils/money');
const { assertWarehouseAccessOrDefault } = require('../warehouses/warehouses.core');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TYPES = ['CONTAINER_ORDER', 'CONTAINER_RECEIPT', 'LOCAL_PURCHASE'];
const STATUSES = ['DRAFT', 'AWAITING_RECEIPT', 'PARTIAL', 'RECEIVED', 'CANCELLED'];
const name = (u) => (u && u.fullName ? u.fullName : '');
const money = (amount, currency) => ({ usd: currency === 'USD' ? amount : 0, kz: currency === 'Kz' ? amount : 0 });

function toDto(o) {
  return {
    id: String(o._id),
    number: o.number,
    type: o.type,
    status: o.status,
    supplierId: String(o.supplierId),
    warehouseId: o.warehouseId ? String(o.warehouseId) : null,
    supplier: o.supplierNameSnapshot || '',
    currency: o.currency,
    goodsAmount: o.goodsAmount,
    totalAmount: o.totalAmount,
    total: money(o.totalAmount, o.currency),
    itemsCount: (o.items || []).length,
    quantity: (o.items || []).reduce((s, i) => s + (i.quantity || 0), 0),
    date: o.date,
    containerNumber: o.containerNumber || '',
    parentOrderId: o.parentOrderId ? String(o.parentOrderId) : null,
    notes: o.notes || '',
    createdByName: name(o.createdBy),
  };
}

function toDetail(o, extra = {}) {
  return {
    ...toDto(o),
    lines: (o.items || []).map((i) => ({
      productId: String(i.productId),
      sku: i.skuSnapshot,
      name: i.nameSnapshot,
      quantity: i.quantity,
      receivedQuantity: i.receivedQuantity || 0,
      availableQuantity: i.availableQuantity === undefined ? undefined : i.availableQuantity,
      damagedQuantity: i.damagedQuantity === undefined ? undefined : i.damagedQuantity,
      unitCost: i.unitCost,
      currency: i.currency,
      lineTotal: i.lineTotal,
      landedUnitCost: i.landedUnitCost,
      landedCurrency: i.landedCurrency,
    })),
    additionalCosts: o.type === 'CONTAINER_RECEIPT' ? o.additionalCosts : undefined,
    ...extra,
  };
}

// GET /api/purchases?type=&status=&supplierId=&search=&from=&to=
async function list(req, res, next) {
  try {
    const { type, status, supplierId, search, from, to } = req.query;
    const q = {};
    if (type) {
      const t = String(type).toUpperCase();
      if (!TYPES.includes(t)) return fail(res, 400, 'Invalid type.');
      q.type = t;
    }
    if (status) {
      const s = String(status).toUpperCase();
      if (!STATUSES.includes(s)) return fail(res, 400, 'Invalid status.');
      q.status = s;
    }
    if (supplierId) {
      if (!validId(supplierId)) return fail(res, 400, 'Invalid supplierId.');
      q.supplierId = supplierId;
    }
    if (from || to) {
      q.date = {};
      if (from) {
        const d = new Date(from);
        if (isNaN(d)) return fail(res, 400, 'Invalid from date.');
        q.date.$gte = d;
      }
      if (to) {
        const d = new Date(to);
        if (isNaN(d)) return fail(res, 400, 'Invalid to date.');
        if (/^\d{4}-\d{2}-\d{2}$/.test(String(to))) d.setUTCHours(23, 59, 59, 999);
        q.date.$lte = d;
      }
    }
    if (search) {
      const rx = new RegExp(esc(String(search).trim()), 'i');
      q.$or = [{ number: rx }, { supplierNameSnapshot: rx }, { containerNumber: rx }];
    }
    const rows = await PurchaseOrder.find(q).sort({ date: -1, createdAt: -1 }).populate('createdBy', 'fullName').lean();
    // Totals per currency over live documents. A container receipt is the arrival of an order
    // already counted, so receipts and cancelled documents stay out.
    let usd = toDecimal(0);
    let kz = toDecimal(0);
    for (const r of rows) {
      if (r.status === 'CANCELLED' || r.status === 'DRAFT' || r.type === 'CONTAINER_RECEIPT') continue;
      if (r.currency === 'USD') usd = usd.plus(r.totalAmount); else kz = kz.plus(r.totalAmount);
    }
    res.json({
      success: true,
      total: rows.length,
      totals: { usd: usd.toDecimalPlaces(2).toNumber(), kz: kz.toDecimalPlaces(2).toNumber() },
      data: rows.map(toDto),
    });
  } catch (e) { next(e); }
}

// GET /api/purchases/:id
async function getOne(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid purchase id.');
    const o = await PurchaseOrder.findById(req.params.id).populate('createdBy', 'fullName').lean();
    if (!o) return fail(res, 404, 'Purchase not found.');
    const extra = {};
    if (o.type === 'CONTAINER_ORDER') {
      const receipts = await PurchaseOrder.find({ parentOrderId: o._id, type: 'CONTAINER_RECEIPT' }).sort({ date: 1 }).lean();
      extra.receipts = receipts.map((r) => ({ id: String(r._id), number: r.number, date: r.date, goodsAmount: r.goodsAmount, additionalCosts: r.additionalCosts }));
    }
    if (o.parentOrderId) {
      const parent = await PurchaseOrder.findById(o.parentOrderId).select('number').lean();
      extra.parentNumber = parent ? parent.number : '';
    }
    res.json({ success: true, data: toDetail(o, extra) });
  } catch (e) { next(e); }
}

// POST /api/purchases/local  { supplierId, items:[{productId, quantity, unitCost}], status: DRAFT|RECEIVED, notes }
// Local purchases are always in Kz from a LOCAL supplier. No exchange rate is involved.
async function createLocal(req, res, next) {
  try {
    const b = req.body || {};
    if (!b.supplierId || !validId(b.supplierId)) return fail(res, 400, 'Valid supplierId is required.');
    if (b.status !== undefined && !['DRAFT', 'RECEIVED'].includes(b.status)) return fail(res, 400, 'status must be DRAFT or RECEIVED.');
    if (Array.isArray(b.items) && b.items.some((i) => !i || !validId(i.productId))) return fail(res, 400, 'Every item needs a valid productId.');
    await assertWarehouseAccessOrDefault(req.user, b.warehouseId || null);
    const { purchase } = await createLocalPurchase({
      supplierId: b.supplierId,
      warehouseId: b.warehouseId || null,
      items: (b.items || []).map((i) => ({ productId: i.productId, quantity: i.quantity, unitCost: i.unitCost })),
      status: b.status || 'RECEIVED',
      notes: b.notes || '',
      performedBy: req.user._id,
    });
    res.status(201).json({ success: true, data: toDetail(purchase.toObject()) });
  } catch (e) { next(e); }
}

// POST /api/purchases/:id/receive  (draft local purchase only)
async function receiveLocal(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid purchase id.');
    const draft = await PurchaseOrder.findById(req.params.id).select('warehouseId').lean();
    if (draft) await assertWarehouseAccessOrDefault(req.user, draft.warehouseId || null);
    const { purchase } = await receiveLocalPurchaseDraft({ purchaseId: req.params.id, performedBy: req.user._id });
    res.json({ success: true, data: toDetail(purchase.toObject()) });
  } catch (e) { next(e); }
}

// POST /api/purchases/:id/cancel  { reason }  (draft local purchase only)
async function cancelLocal(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid purchase id.');
    const { purchase } = await cancelLocalPurchaseDraft({ purchaseId: req.params.id, reason: (req.body && req.body.reason) || '', performedBy: req.user._id });
    res.json({ success: true, data: toDetail(purchase.toObject()) });
  } catch (e) { next(e); }
}

// POST /api/purchases/damaged-replacement
// { supplierId, productId, quantity, replacementQuantity?, unitCost?, adjustSupplierBalance?, reason? }
// The cost is in the product's own currency. No conversion, so no exchange rate is accepted here.
async function replaceDamaged(req, res, next) {
  try {
    const b = req.body || {};
    if (!validId(b.supplierId) || !validId(b.productId)) return fail(res, 400, 'Valid supplierId and productId are required.');
    if (b.adjustSupplierBalance !== undefined && typeof b.adjustSupplierBalance !== 'boolean') return fail(res, 400, 'adjustSupplierBalance must be true or false.');
    if (b.adjustSupplierBalance && !['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT'].includes(req.user.role)) {
      return fail(res, 403, 'Only finance roles can change the supplier balance.');
    }
    const { product, supplier, balanceDelta } = await replaceDamagedGoodsFromSupplier({
      supplierId: b.supplierId,
      productId: b.productId,
      quantity: b.quantity,
      replacementQuantity: b.replacementQuantity === undefined ? null : b.replacementQuantity,
      unitCost: b.unitCost === undefined ? null : b.unitCost,
      adjustSupplierBalance: !!b.adjustSupplierBalance,
      reason: b.reason || '',
      performedBy: req.user._id,
    });
    res.json({
      success: true,
      data: {
        productId: String(product._id),
        sku: product.sku,
        stock: { available: product.stock.available, damaged: product.stock.damaged },
        cost: product.cost,
        currency: product.currency,
        supplierId: String(supplier._id),
        supplierBalances: { usd: supplier.balances.usd, kz: supplier.balances.kz },
        balanceDelta: { amount: balanceDelta, currency: product.currency },
      },
    });
  } catch (e) { next(e); }
}

module.exports = { list, getOne, createLocal, receiveLocal, cancelLocal, replaceDamaged, toDto };
