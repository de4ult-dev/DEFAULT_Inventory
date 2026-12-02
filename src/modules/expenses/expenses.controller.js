const mongoose = require('mongoose');
const Expense = require('./expense');
const User = require('../users/user');
const { ALLOWED_CATEGORIES, createExpense, cancelExpense } = require('./expenses.service');
const { normalizeCurrency } = require('../../shared/utils/guards');
const { toDecimal } = require('../../shared/utils/money');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
const STATUS = { POSTED: 'Posted', CANCELLED: 'Cancelled' };
const name = (u) => (u && u.fullName ? u.fullName : '');

// An expense is in ONE currency (amount + currency). When it was paid from a cashbox of the
// other currency, "paid" shows what really left the cashbox and the rate the user typed.
function toDto(e) {
  const crossCurrency = e.currency !== e.paidCurrency;
  return {
    id: String(e._id),
    number: e.number,
    category: e.category,
    amount: e.amount,
    currency: e.currency,
    paid: { amount: e.paidAmount, currency: e.paidCurrency },
    exchangeRate: crossCurrency ? e.exchangeRate : null,
    cashboxId: String(e.cashboxId),
    cashbox: e.cashboxNameSnapshot || '',
    date: day(e.date),
    status: STATUS[e.status] || e.status,
    rawStatus: e.status,
    isLumpSum: !!e.isLumpSum,
    description: e.description || '',
    createdByName: name(e.createdBy),
    approvedByName: name(e.approvedBy),
    cancelReason: e.cancelReason || '',
    cancelledAt: e.cancelledAt || null,
  };
}

// GET /api/expenses/categories
function categories(req, res) {
  res.json({ success: true, data: ALLOWED_CATEGORIES });
}

// GET /api/expenses?search=&category=&status=posted|cancelled&cashboxId=&currency=&from=&to=
// totals: sum of POSTED expenses per currency, never added together.
async function list(req, res, next) {
  try {
    const { search, category, status, cashboxId, currency, from, to } = req.query;
    const q = {};
    const cat = String(category || '').toUpperCase();
    if (ALLOWED_CATEGORIES.includes(cat)) q.category = cat;
    const s = String(status || '').toUpperCase();
    if (['POSTED', 'CANCELLED'].includes(s)) q.status = s;
    if (cashboxId && validId(cashboxId)) q.cashboxId = cashboxId;
    const cur = normalizeCurrency(currency);
    if (['USD', 'Kz'].includes(cur)) q.currency = cur;
    if (from || to) {
      q.date = {};
      if (from && !isNaN(new Date(from))) q.date.$gte = new Date(from);
      if (to && !isNaN(new Date(to))) q.date.$lte = new Date(to);
    }
    if (search) {
      const rx = new RegExp(esc(search), 'i');
      q.$or = [{ number: rx }, { description: rx }, { cashboxNameSnapshot: rx }];
    }
    const rows = await Expense.find(q).sort({ date: -1, createdAt: -1 })
      .populate('createdBy', 'fullName').populate('approvedBy', 'fullName').lean();
    let usd = toDecimal(0);
    let kz = toDecimal(0);
    for (const r of rows) {
      if (r.status !== 'POSTED') continue;
      if (r.currency === 'USD') usd = usd.plus(r.amount); else kz = kz.plus(r.amount);
    }
    res.json({
      success: true,
      total: rows.length,
      totals: { usd: usd.toDecimalPlaces(2).toNumber(), kz: kz.toDecimalPlaces(2).toNumber() },
      data: rows.map(toDto),
    });
  } catch (e) { next(e); }
}

async function getOne(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid expense id.');
    const e = await Expense.findById(req.params.id)
      .populate('createdBy', 'fullName').populate('approvedBy', 'fullName').lean();
    if (!e) return fail(res, 404, 'Expense not found.');
    res.json({ success: true, data: toDto(e) });
  } catch (err) { next(err); }
}

// POST /api/expenses
// body: { category, amount, currency?, cashboxId, exchangeRate?, isLumpSum?, description?, date? }
// exchangeRate (Kz per USD) is only needed when the expense currency differs from the cashbox currency.
// Overdraft and approval are never taken from the body.
async function create(req, res, next) {
  try {
    const b = req.body || {};
    if (!validId(b.cashboxId)) return fail(res, 400, 'A valid cashboxId is required.');
    if (!(Number(b.amount) > 0)) return fail(res, 400, 'Amount must be greater than zero.');
    if (!ALLOWED_CATEGORIES.includes(String(b.category || 'OTHER').trim().toUpperCase())) {
      return fail(res, 400, `Invalid category. Allowed: ${ALLOWED_CATEGORIES.join(', ')}.`);
    }
    if (b.currency !== undefined && !['USD', 'Kz'].includes(normalizeCurrency(b.currency))) {
      return fail(res, 400, 'Currency must be USD or Kz.');
    }
    const date = b.date && !isNaN(new Date(b.date)) ? new Date(b.date) : new Date();
    const out = await createExpense({
      category: b.category || 'OTHER',
      amount: b.amount,
      currency: b.currency || 'Kz',
      cashboxId: b.cashboxId,
      exchangeRate: b.exchangeRate === undefined ? null : b.exchangeRate,
      isLumpSum: b.isLumpSum === undefined ? true : Boolean(b.isLumpSum),
      description: b.description || '',
      performedBy: req.user._id,
      userRole: req.user.role,
      date,
    });
    res.status(201).json({
      success: true,
      data: { ...toDto(out.expense.toObject()), cashboxBalance: out.cashbox.balance },
    });
  } catch (e) { next(e); }
}

// POST /api/expenses/:id/cancel  body: { reason? }  (SUPER_ADMIN / MANAGER only, by role)
async function cancel(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid expense id.');
    const out = await cancelExpense({
      expenseId: req.params.id,
      reason: (req.body || {}).reason || '',
      performedBy: req.user._id,
      userRole: req.user.role,
    });
    res.json({ success: true, data: { ...toDto(out.expense.toObject()), cashboxBalance: out.cashbox.balance } });
  } catch (e) { next(e); }
}

module.exports = { categories, list, getOne, create, cancel, toDto };
