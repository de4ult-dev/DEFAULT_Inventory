const mongoose = require('mongoose');
const ReturnInvoice = require('./returnInvoice');
const { createReturnInvoice } = require('./returns.service');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');

// Money is always { usd, kz }, never added together.
function toDto(r, withItems = false) {
  const dto = {
    id: String(r._id),
    number: r.number,
    invoiceId: r.invoiceId ? String(r.invoiceId) : null,
    invoiceNumber: r.invoiceNumber || '',
    customerId: r.customerId ? String(r.customerId) : null,
    customer: r.customerNameSnapshot,
    walkIn: !r.customerId,
    date: day(r.date),
    total: { usd: r.totals.usd, kz: r.totals.kz },
    refunded: { usd: r.refundedAmount.usd, kz: r.refundedAmount.kz },
    credited: { usd: r.creditedAmount.usd, kz: r.creditedAmount.kz },
    reason: r.reason || '',
    itemsCount: (r.items || []).length,
  };
  if (withItems) {
    dto.items = (r.items || []).map((i) => ({
      productId: String(i.productId), sku: i.skuSnapshot, name: i.nameSnapshot,
      quantity: i.quantity, unitPrice: i.unitPrice, currency: i.currency,
      lineTotal: i.lineTotal, stockBucket: i.stockBucket,
    }));
  }
  return dto;
}

// GET /api/returns?search=&customerId=&invoiceId=&from=&to=
async function list(req, res, next) {
  try {
    const { search, customerId, invoiceId, from, to } = req.query;
    const q = {};
    if (customerId && validId(customerId)) q.customerId = customerId;
    if (invoiceId && validId(invoiceId)) q.invoiceId = invoiceId;
    if (from || to) {
      q.date = {};
      if (from && !isNaN(new Date(from))) q.date.$gte = new Date(from);
      if (to && !isNaN(new Date(to))) q.date.$lte = new Date(to);
    }
    if (search) {
      const rx = new RegExp(esc(search), 'i');
      q.$or = [{ number: rx }, { customerNameSnapshot: rx }, { invoiceNumber: rx }];
    }
    const rows = await ReturnInvoice.find(q).sort({ date: -1, createdAt: -1 }).lean();
    res.json({ success: true, total: rows.length, data: rows.map((r) => toDto(r)) });
  } catch (e) { next(e); }
}

async function getOne(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid return id.');
    const r = await ReturnInvoice.findById(req.params.id).lean();
    if (!r) return fail(res, 404, 'Return not found.');
    res.json({ success: true, data: toDto(r, true) });
  } catch (e) { next(e); }
}

// POST /api/returns
// body: { invoiceId?, customerId?, items:[{productId, quantity, stockBucket?}],
//         refunds?:[{cashboxId, amount, currency?, notes?}], reason? }
// With invoiceId: price and customer come from the invoice and quantity is capped at what is
// still returnable. Without it (standalone), customerId and price list apply as before.
// No currency conversion: a refund must be paid from a cashbox in the currency being refunded.
async function create(req, res, next) {
  try {
    const b = req.body || {};
    if (b.invoiceId && !validId(b.invoiceId)) return fail(res, 400, 'Invalid invoiceId.');
    if (b.customerId && !validId(b.customerId)) return fail(res, 400, 'Invalid customerId.');
    if (!Array.isArray(b.items) || b.items.length === 0) return fail(res, 400, 'Return must contain at least one item.');
    for (const it of b.items) {
      if (!it || !validId(it.productId)) return fail(res, 400, 'Each item needs a valid productId.');
      if (!(Number(it.quantity) > 0)) return fail(res, 400, 'Each item needs a quantity greater than zero.');
    }
    const refunds = Array.isArray(b.refunds) ? b.refunds : [];
    for (const r of refunds) {
      if (!r || !validId(r.cashboxId)) return fail(res, 400, 'Each refund needs a valid cashboxId.');
      if (r.exchangeRate !== undefined && r.exchangeRate !== null) {
        return fail(res, 400, 'Exchange rate is not allowed on returns.');
      }
    }
    const date = b.date && !isNaN(new Date(b.date)) ? new Date(b.date) : new Date();
    const out = await createReturnInvoice({
      invoiceId: b.invoiceId || null,
      customerId: b.customerId || null,
      priceList: b.priceList || null,
      items: b.items.map((i) => ({
        productId: i.productId, quantity: i.quantity, stockBucket: i.stockBucket,
        unitPrice: i.unitPrice, // refused for invoice returns; role-only for standalone
      })),
      refunds: refunds.map((r) => ({ cashboxId: r.cashboxId, amount: r.amount, currency: r.currency, notes: r.notes })),
      reason: b.reason || '',
      performedBy: req.user._id,
      date,
      userRole: req.user.role,
    });
    res.status(201).json({ success: true, data: toDto(out.returnInvoice, true) });
  } catch (e) { next(e); }
}

module.exports = { list, getOne, create };
