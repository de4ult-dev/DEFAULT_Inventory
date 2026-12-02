const mongoose = require('mongoose');
const Invoice = require('./invoice');
const InvoiceItem = require('./invoiceItems');
const Payment = require('./payment');
const { createInvoice, cancelInvoice } = require('./invoice.service');
const { getReturnedQtyByProduct } = require('../returns/returns.service');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
const STATUS = { PAID: 'Paid', UNPAID: 'Unpaid', PARTIAL: 'Partial', CANCELLED: 'Cancelled' };

// Two currencies, never added together: every money field is { usd, kz }.
function toDto(inv) {
  return {
    id: String(inv._id),
    number: inv.number,
    customerId: inv.customerId ? String(inv.customerId) : null,
    customer: inv.customerNameSnapshot,
    walkIn: !inv.customerId,
    type: inv.type,
    date: day(inv.date),
    total: { usd: inv.totals.usd, kz: inv.totals.kz },
    collected: { usd: inv.paidAmount.usd, kz: inv.paidAmount.kz },
    open: { usd: inv.remainingAmount.usd, kz: inv.remainingAmount.kz },
    status: STATUS[inv.status] || inv.status,
    rawStatus: inv.status,
    cancelReason: inv.cancelReason || '',
    cancelledAt: inv.cancelledAt || null,
    notes: inv.notes || '',
  };
}

const itemDto = (i) => ({
  productId: String(i.productId), sku: i.skuSnapshot, name: i.nameSnapshot,
  quantity: i.quantity, unitPrice: i.unitPrice, currency: i.currency, lineTotal: i.lineTotal,
});
const paymentDto = (p) => ({
  id: String(p._id), number: p.number, cashboxId: String(p.cashboxId), date: day(p.date),
  amount: p.originalAmount, currency: p.paymentCurrency,
  settled: p.settledAmount, settledCurrency: p.invoiceCurrency, notes: p.notes || '',
});

// GET /api/invoices?search=&status=paid|unpaid|partial|cancelled&type=&customerId=&from=&to=
async function list(req, res, next) {
  try {
    const { search, status, type, customerId, from, to } = req.query;
    const q = {};
    const s = String(status || '').toUpperCase();
    if (['PAID', 'UNPAID', 'PARTIAL', 'CANCELLED'].includes(s)) q.status = s;
    const t = String(type || '').toUpperCase();
    if (['CASH', 'CREDIT', 'WHOLESALE', 'MIXED'].includes(t)) q.type = t;
    if (customerId && validId(customerId)) q.customerId = customerId;
    if (from || to) {
      q.date = {};
      if (from && !isNaN(new Date(from))) q.date.$gte = new Date(from);
      if (to && !isNaN(new Date(to))) q.date.$lte = new Date(to);
    }
    if (search) {
      const rx = new RegExp(esc(search), 'i');
      q.$or = [{ number: rx }, { customerNameSnapshot: rx }];
    }
    const rows = await Invoice.find(q).sort({ date: -1, createdAt: -1 }).lean();
    res.json({ success: true, total: rows.length, data: rows.map(toDto) });
  } catch (e) { next(e); }
}

// GET /api/invoices/:id -> invoice + items + payments (the detail screen)
async function getOne(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid invoice id.');
    const inv = await Invoice.findById(req.params.id).lean();
    if (!inv) return fail(res, 404, 'Invoice not found.');
    const [items, pays] = await Promise.all([
      InvoiceItem.find({ invoiceId: inv._id }).lean(),
      Payment.find({ invoiceId: inv._id }).sort({ date: 1 }).lean(),
    ]);
    // How much of each product can still come back ("Return items" button).
    const returned = await getReturnedQtyByProduct(inv._id);
    const itemsOut = items.map((i) => ({
      ...itemDto(i),
      returnedQty: returned[String(i.productId)] || 0,
    }));
    const soldByProduct = {};
    for (const i of items) soldByProduct[String(i.productId)] = (soldByProduct[String(i.productId)] || 0) + i.quantity;
    for (const o of itemsOut) {
      o.returnableQty = Math.max(0, +(soldByProduct[o.productId] - o.returnedQty).toFixed(6));
    }
    res.json({ success: true, data: { ...toDto(inv), items: itemsOut, payments: pays.map(paymentDto) } });
  } catch (e) { next(e); }
}

// POST /api/invoices
// body: { customerId?, isWalkIn?, type?, priceList?, items:[{productId, quantity, unitPrice?}],
//         payments?:[{cashboxId, amount, currency?}], notes?, date? }
// Walk-in (no customerId) must be paid in full. A custom unitPrice is decided by the
// user's role only (never by anything in the request body).
async function create(req, res, next) {
  try {
    const b = req.body || {};
    if (b.customerId && !validId(b.customerId)) return fail(res, 400, 'Invalid customerId.');
    if (!Array.isArray(b.items) || b.items.length === 0) return fail(res, 400, 'Invoice must contain at least one item.');
    for (const it of b.items) {
      if (!it || !validId(it.productId)) return fail(res, 400, 'Each item needs a valid productId.');
      if (!(Number(it.quantity) > 0)) return fail(res, 400, 'Each item needs a quantity greater than zero.');
    }
    const payments = Array.isArray(b.payments) ? b.payments : [];
    for (const p of payments) {
      if (!p || !validId(p.cashboxId)) return fail(res, 400, 'Each payment needs a valid cashboxId.');
    }
    const date = b.date && !isNaN(new Date(b.date)) ? new Date(b.date) : new Date();
    const out = await createInvoice({
      customerId: b.customerId || null,
      isWalkIn: !b.customerId || b.isWalkIn === true,
      type: String(b.type || 'CASH').toUpperCase(),
      priceList: b.priceList || null,
      items: b.items,
      payments,
      notes: b.notes || '',
      performedBy: req.user._id,
      date,
      userRole: req.user.role,
    });
    res.status(201).json({
      success: true,
      data: { ...toDto(out.invoice), items: out.items.map(itemDto), payments: out.payments.map(paymentDto) },
    });
  } catch (e) { next(e); }
}

// POST /api/invoices/:id/cancel  body: { reason? }
async function cancel(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid invoice id.');
    const out = await cancelInvoice({
      invoiceId: req.params.id,
      reason: (req.body || {}).reason || '',
      performedBy: req.user._id,
    });
    res.json({ success: true, data: toDto(out.invoice) });
  } catch (e) { next(e); }
}

module.exports = { list, getOne, create, cancel };
