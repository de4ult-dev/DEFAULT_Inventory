const mongoose = require('mongoose');
const SupplierPayment = require('./supplierPayment');
const { createSupplierPayment, cancelSupplierPayment, applySupplierCredit } = require('./supplierPayments.service');
const { toDecimal } = require('../../shared/utils/money');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const name = (u) => (u && u.fullName ? u.fullName : '');
const STATUS = { POSTED: 'Posted', CANCELLED: 'Cancelled' };

function toDto(p) {
  return {
    id: String(p._id),
    number: p.number,
    status: STATUS[p.status] || p.status,
    rawStatus: p.status,
    supplierId: String(p.supplierId),
    supplier: p.supplierNameSnapshot || '',
    cashboxId: String(p.cashboxId),
    cashbox: p.cashboxNameSnapshot || '',
    currency: p.currency,
    amount: p.amount,
    // The debt this payment settles. Same as currency unless it was paid in the other currency at a rate.
    settleCurrency: p.settleCurrency || p.currency,
    settledAmount: p.settledAmount === null || p.settledAmount === undefined ? p.amount : p.settledAmount,
    rate: p.rate === null || p.rate === undefined ? null : p.rate,
    orderId: p.orderId ? String(p.orderId) : null,
    reference: p.reference || '',
    creditAmount: p.creditAmount || 0,
    paid: { usd: p.currency === 'USD' ? p.amount : 0, kz: p.currency === 'Kz' ? p.amount : 0 },
    date: p.date,
    notes: p.notes || '',
    createdByName: name(p.createdBy),
    cancelReason: p.cancelReason || '',
    cancelledAt: p.cancelledAt || null,
  };
}

// GET /api/supplier-payments?supplierId=&cashboxId=&status=&from=&to=
async function list(req, res, next) {
  try {
    const { supplierId, cashboxId, status, from, to } = req.query;
    const q = {};
    if (supplierId) { if (!validId(supplierId)) return fail(res, 400, 'Invalid supplierId.'); q.supplierId = supplierId; }
    if (cashboxId) { if (!validId(cashboxId)) return fail(res, 400, 'Invalid cashboxId.'); q.cashboxId = cashboxId; }
    if (status) {
      const s = String(status).toUpperCase();
      if (!['POSTED', 'CANCELLED'].includes(s)) return fail(res, 400, 'Invalid status.');
      q.status = s;
    }
    if (from || to) {
      q.date = {};
      if (from) { const d = new Date(from); if (isNaN(d)) return fail(res, 400, 'Invalid from date.'); q.date.$gte = d; }
      if (to) {
        const d = new Date(to);
        if (isNaN(d)) return fail(res, 400, 'Invalid to date.');
        if (/^\d{4}-\d{2}-\d{2}$/.test(String(to))) d.setUTCHours(23, 59, 59, 999);
        q.date.$lte = d;
      }
    }
    const rows = await SupplierPayment.find(q).sort({ date: -1, createdAt: -1 }).populate('createdBy', 'fullName').lean();
    let usd = toDecimal(0);
    let kz = toDecimal(0);
    for (const r of rows) {
      if (r.status !== 'POSTED') continue;
      if (r.currency === 'USD') usd = usd.plus(r.amount); else kz = kz.plus(r.amount);
    }
    res.json({ success: true, total: rows.length, totals: { usd: usd.toDecimalPlaces(2).toNumber(), kz: kz.toDecimalPlaces(2).toNumber() }, data: rows.map(toDto) });
  } catch (e) { next(e); }
}

async function getOne(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid payment id.');
    const p = await SupplierPayment.findById(req.params.id).populate('createdBy', 'fullName').lean();
    if (!p) return fail(res, 404, 'Supplier payment not found.');
    res.json({ success: true, data: toDto(p) });
  } catch (e) { next(e); }
}

// POST /api/supplier-payments  { supplierId, cashboxId, amount, settleCurrency?, rate?, orderId?, reference?, notes?, date? }
// The cashbox's currency is what leaves it. When settleCurrency is the other currency the payment settles it at
// `rate` (Kz per USD): the supplier's balance moves in the debt currency only, never summed across currencies.
async function create(req, res, next) {
  try {
    const b = req.body || {};
    if (!validId(b.supplierId)) return fail(res, 400, 'Valid supplierId is required.');
    if (!validId(b.cashboxId)) return fail(res, 400, 'Valid cashboxId is required.');
    if (typeof b.amount !== 'number' && typeof b.amount !== 'string') return fail(res, 400, 'amount is required.');
    let date = new Date();
    if (b.date !== undefined) {
      date = new Date(b.date);
      if (isNaN(date)) return fail(res, 400, 'Invalid date.');
      if (date.getTime() > Date.now() + 24 * 3600 * 1000) return fail(res, 400, 'Date cannot be in the future.');
    }
    const { payment, supplier } = await createSupplierPayment({
      supplierId: b.supplierId, cashboxId: b.cashboxId, amount: b.amount,
      currency: b.currency || null, settleCurrency: b.settleCurrency || null, rate: b.rate, orderId: b.orderId || null,
      reference: b.reference || '', notes: b.notes || '', date, performedBy: req.user._id, confirmOverpay: b.confirmOverpay === true,
    });
    res.status(201).json({
      success: true,
      data: { ...toDto(payment.toObject()), supplierBalances: { usd: supplier.balances.usd, kz: supplier.balances.kz }, supplierCredit: { usd: supplier.creditBalances?.usd || 0, kz: supplier.creditBalances?.kz || 0 } },
    });
  } catch (e) { next(e); }
}

// POST /api/supplier-payments/:id/cancel  { reason }   (SUPER_ADMIN, MANAGER)
async function cancel(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid payment id.');
    const { payment, supplier } = await cancelSupplierPayment({ paymentId: req.params.id, reason: (req.body && req.body.reason) || '', performedBy: req.user._id });
    res.json({ success: true, data: { ...toDto(payment.toObject()), supplierBalances: { usd: supplier.balances.usd, kz: supplier.balances.kz } } });
  } catch (e) { next(e); }
}

// POST /api/supplier-payments/apply-credit  { supplierId, currency, amount? }
// Uses the advance paid earlier against what we owe in the same currency. No cash moves.
async function applyCredit(req, res, next) {
  try {
    const b = req.body || {};
    if (!validId(b.supplierId)) return fail(res, 400, 'Valid supplierId is required.');
    const out = await applySupplierCredit({ supplierId: b.supplierId, currency: b.currency, amount: b.amount, performedBy: req.user._id });
    res.json({ success: true, data: { applied: out.applied, currency: out.currency, supplierBalances: { usd: out.supplier.balances.usd, kz: out.supplier.balances.kz }, supplierCredit: { usd: out.supplier.creditBalances.usd, kz: out.supplier.creditBalances.kz } } });
  } catch (e) { next(e); }
}

module.exports = { list, getOne, create, cancel, applyCredit, toDto };
