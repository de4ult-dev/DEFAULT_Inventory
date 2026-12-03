const mongoose = require('mongoose');
const WarehouseTransfer = require('./warehouseTransfer');
const svc = require('./warehouseTransfers.service');
const { ensureDefault } = require('./warehouses.core');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const fix = (e, res, next) => (e && e.statusCode ? fail(res, e.statusCode, e.message) : next(e));

function toDto(t) {
  const o = t.toObject ? t.toObject() : t;
  return {
    id: o._id, number: o.number, status: o.status, date: o.date,
    fromWarehouseId: o.fromWarehouseId, toWarehouseId: o.toWarehouseId,
    items: (o.items || []).map((i) => ({
      productId: i.productId, sku: i.skuSnapshot, name: i.nameSnapshot, stockBucket: i.stockBucket,
      quantity: i.quantity, receivedQuantity: i.receivedQuantity, unitCost: i.unitCost, currency: i.currency,
    })),
    differences: (o.differences || []).map((d) => ({
      productId: d.productId, stockBucket: d.stockBucket, quantity: d.quantity, status: d.status,
      resolvedBy: d.resolvedBy, resolvedAt: d.resolvedAt, resolutionNotes: d.resolutionNotes,
    })),
    hasOpenDifferences: (o.differences || []).some((d) => d.status === 'UNDER_REVIEW'),
    notes: o.notes, receiveNotes: o.receiveNotes, cancelReason: o.cancelReason,
    receivedAt: o.receivedAt, cancelledAt: o.cancelledAt, createdBy: o.createdBy, createdAt: o.createdAt,
  };
}

// GET /api/warehouse-transfers?status=&warehouseId=&underReview=true
async function list(req, res, next) {
  try {
    const f = {};
    if (req.query.status) f.status = String(req.query.status).toUpperCase();
    if (req.query.warehouseId) {
      if (!validId(req.query.warehouseId)) return fail(res, 400, 'Invalid warehouseId.');
      f.$or = [{ fromWarehouseId: req.query.warehouseId }, { toWarehouseId: req.query.warehouseId }];
    }
    if (String(req.query.underReview) === 'true') f['differences.status'] = 'UNDER_REVIEW';
    const rows = await WarehouseTransfer.find(f).sort({ date: -1, createdAt: -1 }).limit(500);
    res.json({ success: true, total: rows.length, data: rows.map(toDto) });
  } catch (e) { next(e); }
}

async function getOne(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid transfer id.');
    const t = await WarehouseTransfer.findById(req.params.id);
    if (!t) return fail(res, 404, 'Transfer not found.');
    res.json({ success: true, data: toDto(t) });
  } catch (e) { next(e); }
}

// POST { fromWarehouseId?, toWarehouseId?, items:[{productId, quantity, stockBucket?}], notes? }  (no id = main warehouse)
async function create(req, res, next) {
  try {
    const b = req.body || {};
    await ensureDefault();
    const { transfer } = await svc.createTransfer({
      fromWarehouseId: b.fromWarehouseId, toWarehouseId: b.toWarehouseId, items: b.items, notes: String(b.notes || ''),
      performedBy: req.user._id,
    });
    res.status(201).json({ success: true, data: toDto(transfer) });
  } catch (e) { fix(e, res, next); }
}

// POST :id/receive { items?:[{productId, stockBucket?, receivedQuantity}], notes? }
async function receive(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid transfer id.');
    const b = req.body || {};
    const { transfer } = await svc.receiveTransfer({ transferId: req.params.id, items: b.items, notes: String(b.notes || ''), performedBy: req.user._id });
    res.json({ success: true, data: toDto(transfer) });
  } catch (e) { fix(e, res, next); }
}

// POST :id/differences/resolve { productId, stockBucket?, resolution:'WRITE_OFF'|'FOUND', notes }  (SUPER_ADMIN, MANAGER by route)
async function resolve(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid transfer id.');
    const b = req.body || {};
    if (!b.productId || !validId(b.productId)) return fail(res, 400, 'Valid productId is required.');
    const { transfer } = await svc.resolveDifference({
      transferId: req.params.id, productId: b.productId, stockBucket: b.stockBucket, resolution: b.resolution,
      notes: String(b.notes || ''), performedBy: req.user._id,
    });
    res.json({ success: true, data: toDto(transfer) });
  } catch (e) { fix(e, res, next); }
}

async function cancel(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid transfer id.');
    const { transfer } = await svc.cancelTransfer({ transferId: req.params.id, reason: String((req.body || {}).reason || ''), performedBy: req.user._id });
    res.json({ success: true, data: toDto(transfer) });
  } catch (e) { fix(e, res, next); }
}

module.exports = { list, getOne, create, receive, resolve, cancel };
