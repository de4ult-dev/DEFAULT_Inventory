const mongoose = require('mongoose');
const Collection = require('./collection');
const { createCollection, cancelCollection } = require('./collections.service');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
const STATUS = { POSTED: 'Posted', CANCELLED: 'Cancelled' };
const normalizeCurrency = (c) => (String(c).trim().toUpperCase() === 'KZ' ? 'Kz' : String(c).trim().toUpperCase() === 'USD' ? 'USD' : String(c).trim());

// A collection is in ONE currency (no conversion): amount + currency, not usd/kz pairs.
function toDto(c) {
  return {
    id: String(c._id),
    number: c.number,
    customerId: String(c.customerId),
    customer: c.customerNameSnapshot,
    cashboxId: String(c.cashboxId),
    amount: c.originalAmount,
    currency: c.paymentCurrency,
    // What the customer paid, the rate the user entered, and what it settled: both amounts, never merged.
    debtCurrency: c.debtCurrency,
    cashboxCurrency: c.cashboxCurrency,
    rate: c.debtCurrency === c.paymentCurrency ? null : c.exchangeRate,
    exchangeRate: c.exchangeRate,
    appliedAmount: c.settledAmount,
    appliedCurrency: c.debtCurrency,
    cashboxAmount: c.cashboxAmount,
    date: day(c.date),
    status: STATUS[c.status] || c.status,
    rawStatus: c.status,
    applyMode: c.applyMode,
    allocations: (c.allocations || []).map((a) => ({
      invoiceId: String(a.invoiceId), invoiceNumber: a.invoiceNumberSnapshot, amount: a.amountSettled, currency: a.currency,
    })),
    notes: c.notes || '',
  };
}

// GET /api/collections?search=&status=posted|cancelled&customerId=&currency=&from=&to=
async function list(req, res, next) {
  try {
    const { search, status, customerId, currency, from, to } = req.query;
    const q = {};
    const s = String(status || '').toUpperCase();
    if (['POSTED', 'CANCELLED'].includes(s)) q.status = s;
    if (customerId && validId(customerId)) q.customerId = customerId;
    const cur = String(currency || '').toUpperCase();
    if (cur === 'USD') q.paymentCurrency = 'USD';
    if (cur === 'KZ') q.paymentCurrency = 'Kz';
    if (from || to) {
      q.date = {};
      if (from && !isNaN(new Date(from))) q.date.$gte = new Date(from);
      if (to && !isNaN(new Date(to))) q.date.$lte = new Date(to);
    }
    if (search) {
      const rx = new RegExp(esc(search), 'i');
      q.$or = [{ number: rx }, { customerNameSnapshot: rx }];
    }
    const rows = await Collection.find(q).sort({ date: -1, createdAt: -1 }).lean();
    res.json({ success: true, total: rows.length, data: rows.map(toDto) });
  } catch (e) { next(e); }
}

async function getOne(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid collection id.');
    const c = await Collection.findById(req.params.id).lean();
    if (!c) return fail(res, 404, 'Collection not found.');
    res.json({ success: true, data: toDto(c) });
  } catch (e) { next(e); }
}

// POST /api/collections
// body: { customerId, cashboxId, amount, debtCurrency?, exchangeRate?, applyMode?: 'CUSTOMER_BALANCE'|'SPECIFIC_INVOICES',
//         allocations?: [{ invoiceId, amount }], notes?, date? }
// The money goes into the cashbox of its own currency. When the debt is in the other currency the user enters
// the rate (Kz per USD); the rate and both amounts are stored on the receipt. Nothing is converted silently.
async function create(req, res, next) {
  try {
    const b = req.body || {};
    if (!validId(b.customerId)) return fail(res, 400, 'A valid customerId is required.');
    if (!validId(b.cashboxId)) return fail(res, 400, 'A valid cashboxId is required.');
    if (!(Number(b.amount) > 0)) return fail(res, 400, 'Amount must be greater than zero.');
    for (const f of ['currency', 'paymentCurrency']) {
      if (b[f] !== undefined && b[f] !== null) {
        return fail(res, 400, `"${f}" is not accepted on collections: the cashbox decides the currency the customer pays in.`);
      }
    }
    const debtCurrency = b.debtCurrency === undefined || b.debtCurrency === null
      ? null
      : normalizeCurrency(b.debtCurrency);
    if (debtCurrency !== null && !['USD', 'Kz'].includes(debtCurrency)) {
      return fail(res, 400, 'debtCurrency must be USD or Kz.');
    }
    const hasRate = b.exchangeRate !== undefined && b.exchangeRate !== null && b.exchangeRate !== '';
    if (hasRate && !(Number.isFinite(Number(b.exchangeRate)) && Number(b.exchangeRate) > 0)) {
      return fail(res, 400, 'exchangeRate must be a number greater than zero (Kz per USD).');
    }
    const mode = String(b.applyMode || 'CUSTOMER_BALANCE').toUpperCase();
    if (!['CUSTOMER_BALANCE', 'SPECIFIC_INVOICES'].includes(mode)) return fail(res, 400, 'Invalid applyMode.');
    const allocations = Array.isArray(b.allocations) ? b.allocations : [];
    if (mode === 'SPECIFIC_INVOICES') {
      if (allocations.length === 0) return fail(res, 400, 'Allocations are required for SPECIFIC_INVOICES.');
      for (const a of allocations) {
        if (!a || !validId(a.invoiceId) || !(Number(a.amount) > 0)) return fail(res, 400, 'Each allocation needs a valid invoiceId and an amount greater than zero.');
      }
    }
    const date = b.date && !isNaN(new Date(b.date)) ? new Date(b.date) : new Date();
    const out = await createCollection({
      customerId: b.customerId,
      cashboxId: b.cashboxId,
      amount: b.amount,
      debtCurrency,
      exchangeRate: hasRate ? Number(b.exchangeRate) : null,
      applyMode: mode,
      allocations: mode === 'SPECIFIC_INVOICES' ? allocations.map((a) => ({ invoiceId: a.invoiceId, amount: a.amount })) : [],
      notes: b.notes || '',
      performedBy: req.user._id,
      date,
    });
    res.status(201).json({
      success: true,
      data: {
        ...toDto(out.collection),
        customerBalance: { usd: out.customer.balances.usd, kz: out.customer.balances.kz },
        customerCredit: { usd: out.customer.creditBalances.usd, kz: out.customer.creditBalances.kz },
        // More than the customer owed in that currency: the extra is kept as credit in the same currency.
        overpayment: out.overpayment || null,
        warnings: out.overpayment ? [out.overpayment.hadDebt ? 'OVERPAYMENT_KEPT_AS_CREDIT' : 'NO_DEBT_IN_CURRENCY_KEPT_AS_CREDIT'] : [],
      },
    });
  } catch (e) { next(e); }
}

// POST /api/collections/:id/cancel  body: { reason? }
async function cancel(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid collection id.');
    const out = await cancelCollection({
      collectionId: req.params.id,
      reason: (req.body || {}).reason || '',
      performedBy: req.user._id,
    });
    res.json({ success: true, data: toDto(out.collection) });
  } catch (e) { next(e); }
}

module.exports = { list, getOne, create, cancel, toDto };
