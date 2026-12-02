const mongoose = require('mongoose');
const WorkerTransfer = require('./workerTransfer');
const { canOverridePrice } = require('../../shared/utils/pricePermission');
const { createTransfer, completeTransfer, cancelTransfer } = require('./transfers.service');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
const STATUS = { PENDING: 'Pending', COMPLETED: 'Completed', CANCELLED: 'Cancelled' };

// Frontend columns: ref, from, to, product, qty, date, status
function toDto(t) {
  return {
    id: String(t._id),
    ref: t.number,
    from: t.fromLocation || 'Main Warehouse',
    to: t.customerNameSnapshot,
    customerId: String(t.customerId),
    productId: String(t.productId),
    product: t.nameSnapshot,
    sku: t.skuSnapshot,
    qty: t.quantity,
    date: day(t.date),
    status: STATUS[t.status] || t.status,
    rawStatus: t.status,
    invoiceId: t.invoiceId ? String(t.invoiceId) : null,
    invoiceNumber: t.invoiceNumber || '',
    notes: t.notes || '',
  };
}

// GET /api/transfers?search=&status=pending|completed|cancelled&customerId=
async function list(req, res, next) {
  try {
    const { search, status, customerId } = req.query;
    const q = {};
    const s = String(status || '').toUpperCase();
    if (['PENDING', 'COMPLETED', 'CANCELLED'].includes(s)) q.status = s;
    if (customerId && validId(customerId)) q.customerId = customerId;
    if (search) {
      const rx = new RegExp(esc(search), 'i');
      q.$or = [{ number: rx }, { customerNameSnapshot: rx }, { nameSnapshot: rx }, { skuSnapshot: rx }, { invoiceNumber: rx }];
    }
    const rows = await WorkerTransfer.find(q).sort({ date: -1, createdAt: -1 }).lean();
    res.json({ success: true, total: rows.length, data: rows.map(toDto) });
  } catch (e) { next(e); }
}

async function getOne(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid transfer id.');
    const t = await WorkerTransfer.findById(req.params.id).lean();
    if (!t) return fail(res, 404, 'Transfer not found.');
    res.json({ success: true, data: toDto(t) });
  } catch (e) { next(e); }
}

// POST /api/transfers  body: { customerId, productId, quantity, date?, notes?, unitPrice? }
// Creates PENDING (no stock effect). unitPrice only for SUPER_ADMIN / MANAGER.
async function create(req, res, next) {
  try {
    const b = req.body || {};
    if (!b.customerId || !validId(b.customerId)) return fail(res, 400, 'Valid customerId is required.');
    if (!b.productId || !validId(b.productId)) return fail(res, 400, 'Valid productId is required.');
    const qty = Number(b.quantity);
    if (!qty || qty <= 0) return fail(res, 400, 'quantity must be greater than zero.');
    const hasPrice = b.unitPrice !== undefined && b.unitPrice !== null && b.unitPrice !== '';
    if (hasPrice && !canOverridePrice(req.user?.role)) {
      return fail(res, 403, 'Only SUPER_ADMIN or MANAGER can set a custom unitPrice.');
    }
    const { transfer } = await createTransfer({
      customerId: b.customerId,
      productId: b.productId,
      quantity: qty,
      unitPrice: hasPrice ? b.unitPrice : null,
      notes: b.notes || '',
      date: b.date ? new Date(b.date) : new Date(),
      performedBy: req.user?._id || null,
    });
    res.status(201).json({ success: true, data: toDto(transfer.toObject()) });
  } catch (e) { next(e); }
}

// POST /api/transfers/:id/complete  -> stock out + CREDIT invoice for the customer
async function complete(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid transfer id.');
    const { transfer, invoice } = await completeTransfer({
      transferId: req.params.id,
      performedBy: req.user?._id || null,
      userRole: req.user?.role || null,
    });
    res.json({
      success: true,
      data: toDto(transfer.toObject()),
      invoice: { id: String(invoice._id), number: invoice.number, totals: invoice.totals, status: invoice.status },
    });
  } catch (e) { next(e); }
}

// POST /api/transfers/:id/cancel  body: { reason }
async function cancel(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid transfer id.');
    const { transfer } = await cancelTransfer({
      transferId: req.params.id,
      reason: (req.body && req.body.reason) || '',
      performedBy: req.user?._id || null,
    });
    res.json({ success: true, data: toDto(transfer.toObject()) });
  } catch (e) { next(e); }
}

module.exports = { list, getOne, create, complete, cancel };
