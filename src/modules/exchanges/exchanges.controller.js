const mongoose = require('mongoose');
const ProductExchange = require('./productExchange');
const { createProductExchange, cancelProductExchange } = require('./exchanges.service');
const { createPendingExchange, completePendingExchange, cancelPendingExchange } = require('./exchanges.pending');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');

// Frontend columns: From Product = what the customer hands back (incoming to us),
// To Product = what we give the customer (outgoing from our stock).
function toDto(x) {
  return {
    id: String(x._id),
    ref: x.number,
    customerId: x.customerId ? String(x.customerId) : null,
    customer: x.customerNameSnapshot || '',
    fromProduct: x.incoming?.nameSnapshot || '',
    fromSku: x.incoming?.skuSnapshot || '',
    fromQty: x.incoming?.quantity || 0,
    fromBucket: x.incoming?.stockBucket || 'AVAILABLE',
    toProduct: x.outgoing?.nameSnapshot || '',
    toSku: x.outgoing?.skuSnapshot || '',
    toQty: x.outgoing?.quantity || 0,
    qty: x.outgoing?.quantity || 0,
    value: x.outgoing?.totalValue || 0,
    currency: x.outgoing?.currency || '',
    date: day(x.date),
    reason: x.reason || '',
    status: x.status === 'CANCELLED' ? 'Cancelled' : x.status === 'PENDING' ? 'Pending' : 'Completed',
    rawStatus: x.status,
  };
}

// GET /api/exchanges?search=&status=pending|completed|cancelled&customerId=
async function list(req, res, next) {
  try {
    const { search, status, customerId } = req.query;
    const q = {};
    if (String(status).toLowerCase() === 'pending') q.status = 'PENDING';
    if (String(status).toLowerCase() === 'completed') q.status = 'POSTED';
    if (String(status).toLowerCase() === 'cancelled') q.status = 'CANCELLED';
    if (customerId && validId(customerId)) q.customerId = customerId;
    if (search) {
      const rx = new RegExp(esc(search), 'i');
      q.$or = [
        { number: rx }, { customerNameSnapshot: rx }, { reason: rx },
        { 'outgoing.nameSnapshot': rx }, { 'incoming.nameSnapshot': rx },
      ];
    }
    const rows = await ProductExchange.find(q).sort({ date: -1, createdAt: -1 }).lean();
    res.json({ success: true, total: rows.length, data: rows.map(toDto) });
  } catch (e) { next(e); }
}

async function getOne(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid exchange id.');
    const x = await ProductExchange.findById(req.params.id).lean();
    if (!x) return fail(res, 404, 'Exchange not found.');
    res.json({ success: true, data: { ...toDto(x), outgoing: x.outgoing, incoming: x.incoming, exchangeRate: x.exchangeRate } });
  } catch (e) { next(e); }
}

// POST /api/exchanges
// body: { customerId, fromProductId, toProductId, quantity, fromQuantity?, fromBucket?, reason, date?, exchangeRate? }
//  fromProductId = product the customer returns, toProductId = product we give
//  quantity = qty we give (also used for the returned qty unless fromQuantity is sent)
//  status = omit for PENDING (default), or "COMPLETED" to move stock immediately
//  fromBucket = AVAILABLE (default) or DAMAGED (e.g. defective unit returned)
async function create(req, res, next) {
  try {
    const b = req.body || {};
    if (!b.fromProductId || !validId(b.fromProductId)) return fail(res, 400, 'Valid fromProductId is required.');
    if (!b.toProductId || !validId(b.toProductId)) return fail(res, 400, 'Valid toProductId is required.');
    if (b.customerId && !validId(b.customerId)) return fail(res, 400, 'Invalid customerId.');
    const qty = Number(b.quantity);
    if (!qty || qty <= 0) return fail(res, 400, 'quantity must be greater than zero.');
    const fromQty = b.fromQuantity ? Number(b.fromQuantity) : qty;

    const args = {
      customerId: b.customerId || null,
      outgoing: { productId: b.toProductId, quantity: qty, stockBucket: 'AVAILABLE' },
      incoming: { productId: b.fromProductId, quantity: fromQty, stockBucket: b.fromBucket || 'AVAILABLE' },
      exchangeRate: b.exchangeRate || null,
      reason: b.reason || '',
      performedBy: req.user?._id || null,
      date: b.date ? new Date(b.date) : new Date(),
    };
    // default: PENDING (no stock movement). Send status:"COMPLETED" to move stock immediately.
    const immediate = String(b.status || '').toUpperCase() === 'COMPLETED';
    const { exchange } = immediate ? await createProductExchange(args) : await createPendingExchange(args);
    res.status(201).json({ success: true, data: toDto(exchange.toObject ? exchange.toObject() : exchange) });
  } catch (e) { next(e); }
}

// POST /api/exchanges/:id/complete  (PENDING -> Completed, stock moves now)
async function complete(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid exchange id.');
    const { exchange } = await completePendingExchange({
      exchangeId: req.params.id,
      performedBy: req.user?._id || null,
    });
    res.json({ success: true, data: toDto(exchange.toObject ? exchange.toObject() : exchange) });
  } catch (e) { next(e); }
}

// POST /api/exchanges/:id/cancel  body: { reason }
// Pending: just cancelled (no stock was moved). Completed: stock is restored.
async function cancel(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid exchange id.');
    const reason = (req.body && req.body.reason) || '';
    const performedBy = req.user?._id || null;
    const cur = await ProductExchange.findById(req.params.id).select('status').lean();
    if (!cur) return fail(res, 404, 'Exchange not found.');
    const { exchange } = cur.status === 'PENDING'
      ? await cancelPendingExchange({ exchangeId: req.params.id, reason, performedBy })
      : await cancelProductExchange({ exchangeId: req.params.id, reason, performedBy });
    res.json({ success: true, data: toDto(exchange.toObject ? exchange.toObject() : exchange) });
  } catch (e) { next(e); }
}

module.exports = { list, getOne, create, complete, cancel };
