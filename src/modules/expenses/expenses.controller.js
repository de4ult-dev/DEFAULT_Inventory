const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const Expense = require('./expense');
const User = require('../users/user');
const { createExpense, editExpense, cancelExpense, approveExpense, rejectExpense, computeZakat } = require('./expenses.service');
const { notifyRoles } = require('../notifications/notifications.service');
const cats = require('./expenseCategories.service');
const { normalizeCurrency } = require('../../shared/utils/guards');
const { toDecimal } = require('../../shared/utils/money');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
const STATUS = { PENDING: 'Pending', POSTED: 'Posted', CANCELLED: 'Cancelled', REJECTED: 'Rejected' };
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
    periodFrom: e.periodFrom ? day(e.periodFrom) : null,
    periodTo: e.periodTo ? day(e.periodTo) : null,
    receipt: e.receipt && e.receipt.storedName ? { filename: e.receipt.filename, mimeType: e.receipt.mimeType, size: e.receipt.size, uploadedAt: e.receipt.uploadedAt, url: `/api/expenses/${e._id}/receipt` } : null,
    description: e.description || '',
    // How a zakat expense was worked out; null on every other expense.
    zakat: e.zakat && e.zakat.amount !== null && e.zakat.amount !== undefined
      ? { method: e.zakat.method, ratePercent: e.zakat.ratePercent, baseAmount: e.zakat.baseAmount, amount: e.zakat.amount }
      : null,
    createdByName: name(e.createdBy),
    approvedByName: name(e.approvedBy),
    cancelReason: e.cancelReason || '',
    cancelledAt: e.cancelledAt || null,
  };
}

// GET /api/expenses/categories
// Active category codes only (what the "new expense" form offers).
async function categories(req, res, next) {
  try {
    res.json({ success: true, data: (await cats.listCategories()).map((c) => c.code) });
  } catch (e) { next(e); }
}

// GET /api/expenses/categories/manage -> every category with name, usual currency, on/off and how many expenses use it
async function categoriesManage(req, res, next) {
  try {
    res.json({ success: true, data: await cats.listCategories({ includeInactive: true }) });
  } catch (e) { next(e); }
}

const catDto = (c) => ({ code: c.code, name: c.name, defaultCurrency: c.defaultCurrency || null, isActive: c.isActive, isSystem: !!c.isSystem });

// GET /api/expenses/zakat-quote?method=PERCENT&baseAmount=25000   (or method=FIXED&amount=625)
// What the panel shows before saving: the rate in force, the base and the amount that would be filed.
// The amount is in the base amount's own currency; nothing is converted.
async function zakatQuote(req, res, next) {
  try {
    const q = req.query || {};
    const out = await computeZakat({ method: q.method || 'PERCENT', baseAmount: q.baseAmount, amount: q.amount });
    res.json({ success: true, data: { ...out, currency: q.currency ? normalizeCurrency(q.currency) : null } });
  } catch (e) { next(e); }
}

// POST /api/expenses/categories  body: { name, code?, defaultCurrency? }
async function categoryCreate(req, res, next) {
  try {
    const b = req.body || {};
    const c = await cats.createCategory({ code: b.code, name: b.name, defaultCurrency: b.defaultCurrency, performedBy: req.user._id });
    res.status(201).json({ success: true, data: catDto(c) });
  } catch (e) { next(e); }
}

// PUT /api/expenses/categories/:code  body: { name?, defaultCurrency? }
async function categoryUpdate(req, res, next) {
  try {
    const b = req.body || {};
    const c = await cats.updateCategory(req.params.code, { name: b.name, defaultCurrency: b.defaultCurrency, performedBy: req.user._id });
    res.json({ success: true, data: catDto(c) });
  } catch (e) { next(e); }
}

// PATCH /api/expenses/categories/:code/status  body: { isActive }  (switch off, never delete)
async function categoryStatus(req, res, next) {
  try {
    const b = req.body || {};
    if (typeof b.isActive !== 'boolean') return fail(res, 400, 'isActive (true or false) is required.');
    const c = await cats.setCategoryActive(req.params.code, b.isActive, { performedBy: req.user._id });
    res.json({ success: true, data: catDto(c) });
  } catch (e) { next(e); }
}

// GET /api/expenses/summary?month=YYYY-MM   (default: this month)
// The cards: this month per currency, last month, number of expenses, top category per currency.
async function summary(req, res, next) {
  try {
    const now = new Date();
    let y = now.getUTCFullYear(); let m = now.getUTCMonth();
    if (req.query.month) {
      const mm = /^(\d{4})-(\d{2})$/.exec(String(req.query.month));
      if (!mm || +mm[2] < 1 || +mm[2] > 12) return fail(res, 400, 'month must look like 2026-12.');
      y = +mm[1]; m = +mm[2] - 1;
    }
    const start = new Date(Date.UTC(y, m, 1)); const end = new Date(Date.UTC(y, m + 1, 1));
    const pStart = new Date(Date.UTC(y, m - 1, 1));
    const rows = await Expense.find({ status: 'POSTED', date: { $gte: pStart, $lt: end } }).lean();
    const zero = () => ({ usd: toDecimal(0), kz: toDecimal(0) });
    const cur = zero(); const prev = zero(); const by = { usd: {}, kz: {} }; let count = 0;
    for (const r of rows) {
      const k = r.currency === 'USD' ? 'usd' : 'kz';
      if (r.date >= start) {
        cur[k] = cur[k].plus(r.amount); count += 1;
        by[k][r.category] = toDecimal(by[k][r.category] || 0).plus(r.amount);
      } else prev[k] = prev[k].plus(r.amount);
    }
    const top = (k) => {
      const e = Object.entries(by[k]).sort((a, b) => b[1].comparedTo(a[1]))[0];
      return e ? { category: e[0], amount: e[1].toDecimalPlaces(2).toNumber() } : null;
    };
    const n = (d) => d.toDecimalPlaces(2).toNumber();
    res.json({
      success: true,
      month: `${y}-${String(m + 1).padStart(2, '0')}`,
      thisMonth: { usd: n(cur.usd), kz: n(cur.kz) },
      lastMonth: { usd: n(prev.usd), kz: n(prev.kz) },
      count,
      topCategory: { usd: top('usd'), kz: top('kz') },
    });
  } catch (e) { next(e); }
}

// GET /api/expenses?search=&category=&status=pending|posted|cancelled|rejected&cashboxId=&currency=&from=&to=
// totals: sum of POSTED expenses per currency, never added together.
async function list(req, res, next) {
  try {
    const { search, category, status, cashboxId, currency, from, to } = req.query;
    const q = {};
    const cat = String(category || '').toUpperCase();
    if (cat) q.category = cat;
    const s = String(status || '').toUpperCase();
    if (['PENDING', 'POSTED', 'CANCELLED', 'REJECTED'].includes(s)) q.status = s;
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

function parsePeriod(b) {
  const out = { from: null, to: null };
  for (const [k, key] of [['periodFrom', 'from'], ['periodTo', 'to']]) {
    if (b[k] === undefined || b[k] === null || b[k] === '') continue;
    const d = new Date(b[k]);
    if (isNaN(d)) return { error: `Invalid ${k}.` };
    out[key] = d;
  }
  if (out.from && out.to && out.from > out.to) return { error: 'periodFrom must be before periodTo.' };
  return out;
}

// POST /api/expenses
// body: { category, amount, currency?, cashboxId, exchangeRate?, isLumpSum?, description?, date? }
// exchangeRate (Kz per USD) is only needed when the expense currency differs from the cashbox currency.
// Overdraft and approval are never taken from the body.
async function create(req, res, next) {
  try {
    const b = req.body || {};
    if (!validId(b.cashboxId)) return fail(res, 400, 'A valid cashboxId is required.');
    // A zakat expense takes its amount from the calculation, so the amount is optional there.
    const zakat = b.zakat || null;
    if (zakat && (typeof zakat !== 'object' || Array.isArray(zakat))) return fail(res, 400, 'zakat must be an object.');
    if (!zakat && !(Number(b.amount) > 0)) return fail(res, 400, 'Amount must be greater than zero.');
    if (b.currency !== undefined && !['USD', 'Kz'].includes(normalizeCurrency(b.currency))) {
      return fail(res, 400, 'Currency must be USD or Kz.');
    }
    const date = b.date && !isNaN(new Date(b.date)) ? new Date(b.date) : new Date();
    const period = parsePeriod(b);
    if (period.error) return fail(res, 400, period.error);
    const out = await createExpense({
      category: b.category || 'OTHER',
      amount: b.amount,
      currency: b.currency || 'Kz',
      cashboxId: b.cashboxId,
      exchangeRate: b.exchangeRate === undefined ? null : b.exchangeRate,
      isLumpSum: b.isLumpSum === undefined ? true : Boolean(b.isLumpSum),
      periodFrom: period.from,
      periodTo: period.to,
      description: b.description || '',
      zakat,
      performedBy: req.user._id,
      userRole: req.user.role,
      date,
    });
    if (out.pending) {
      await notifyRoles({
        roles: ['SUPER_ADMIN', 'MANAGER'], type: 'EXPENSE_PENDING',
        title: `Expense ${out.expense.number} is waiting for approval`,
        entityType: 'Expense', entityId: out.expense._id, exceptUserId: req.user._id, dedupeKey: `expense-pending:${out.expense._id}`,
      });
    }
    res.status(201).json({
      success: true,
      data: { ...toDto(out.expense.toObject()), cashboxBalance: out.cashbox.balance },
    });
  } catch (e) { next(e); }
}

// POST /api/expenses/:id/approve   (SUPER_ADMIN / MANAGER by route role; nothing in the body counts)
async function approve(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid expense id.');
    const out = await approveExpense({ expenseId: req.params.id, userRole: req.user.role, performedBy: req.user._id });
    const e = await Expense.findById(out.expense._id).populate('createdBy', 'fullName').populate('approvedBy', 'fullName').lean();
    res.json({ success: true, data: { ...toDto(e), cashboxBalance: out.cashbox.balance } });
  } catch (e) { next(e); }
}

// POST /api/expenses/:id/reject  body: { reason? }   (SUPER_ADMIN / MANAGER by route role)
async function reject(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid expense id.');
    const out = await rejectExpense({ expenseId: req.params.id, reason: (req.body || {}).reason || '', userRole: req.user.role, performedBy: req.user._id });
    res.json({ success: true, data: toDto(out.expense.toObject()) });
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

// PUT /api/expenses/:id  body: any of { category, description, date, periodFrom, periodTo, isLumpSum, amount, currency, cashboxId, exchangeRate }
// Changing amount, currency, cashbox or rate needs SUPER_ADMIN or MANAGER (by role). Cancelled expenses cannot be edited.
async function update(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid expense id.');
    const b = req.body || {};
    const changes = {};
    for (const k of ['category', 'description', 'isLumpSum', 'amount', 'exchangeRate']) if (b[k] !== undefined) changes[k] = b[k];
    if (b.cashboxId !== undefined) {
      if (!validId(b.cashboxId)) return fail(res, 400, 'A valid cashboxId is required.');
      changes.cashboxId = b.cashboxId;
    }
    if (b.currency !== undefined) {
      if (!['USD', 'Kz'].includes(normalizeCurrency(b.currency))) return fail(res, 400, 'Currency must be USD or Kz.');
      changes.currency = b.currency;
    }
    if (b.amount !== undefined && !(Number(b.amount) > 0)) return fail(res, 400, 'Amount must be greater than zero.');
    if (b.date !== undefined) {
      if (isNaN(new Date(b.date))) return fail(res, 400, 'Invalid date.');
      changes.date = new Date(b.date);
    }
    for (const k of ['periodFrom', 'periodTo']) {
      if (b[k] === undefined) continue;
      if (b[k] === null || b[k] === '') changes[k] = null;
      else if (isNaN(new Date(b[k]))) return fail(res, 400, `Invalid ${k}.`);
      else changes[k] = new Date(b[k]);
    }
    if (!Object.keys(changes).length) return fail(res, 400, 'Nothing to change.');
    const out = await editExpense({ expenseId: req.params.id, changes, userRole: req.user.role, performedBy: req.user._id });
    const e = await Expense.findById(out.expense._id).populate('createdBy', 'fullName').populate('approvedBy', 'fullName').lean();
    res.json({ success: true, data: toDto(e) });
  } catch (e) { next(e); }
}

// ---- receipt attachment: stored on the server disk (UPLOAD_DIR or ./uploads), 5 MB, JPEG/PNG/WEBP/PDF.
// The file is only served through GET /api/expenses/:id/receipt, which needs a login.
const RECEIPT_MAX = 5 * 1024 * 1024;
const receiptDir = () => path.join(process.env.UPLOAD_DIR || path.join(process.cwd(), 'uploads'), 'expenses');
function sniff(buf) {
  if (buf.length > 12 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: '.jpg' };
  if (buf.length > 12 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: '.png' };
  if (buf.length > 12 && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return { mime: 'image/webp', ext: '.webp' };
  if (buf.length > 5 && buf.slice(0, 5).toString() === '%PDF-') return { mime: 'application/pdf', ext: '.pdf' };
  return null;
}
const removeFile = async (name) => { if (name) await fs.promises.unlink(path.join(receiptDir(), path.basename(name))).catch(() => {}); };

// POST /api/expenses/:id/receipt?filename=receipt.jpg   body: the raw file (Content-Type image/jpeg, image/png, image/webp or application/pdf)
async function receiptUpload(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid expense id.');
    const buf = Buffer.isBuffer(req.body) ? req.body : null;
    if (!buf || !buf.length) return fail(res, 400, 'Send the file as the request body (image/jpeg, image/png, image/webp or application/pdf).');
    if (buf.length > RECEIPT_MAX) return fail(res, 413, 'The file is larger than 5 MB.');
    const kind = sniff(buf);
    if (!kind) return fail(res, 400, 'Only JPEG, PNG, WEBP or PDF files are accepted.');
    const e = await Expense.findById(req.params.id);
    if (!e) return fail(res, 404, 'Expense not found.');
    if (e.status === 'CANCELLED') return fail(res, 400, 'A cancelled expense cannot take a receipt.');
    await fs.promises.mkdir(receiptDir(), { recursive: true });
    const storedName = `${e._id}-${Date.now()}${kind.ext}`;
    await fs.promises.writeFile(path.join(receiptDir(), storedName), buf);
    const old = e.receipt && e.receipt.storedName;
    const shown = path.basename(String(req.query.filename || `receipt${kind.ext}`)).replace(/[^\w.\- ]/g, '_').slice(0, 100);
    e.receipt = { filename: shown, storedName, mimeType: kind.mime, size: buf.length, uploadedAt: new Date(), uploadedBy: req.user._id };
    await e.save();
    await removeFile(old);
    res.status(201).json({ success: true, data: toDto(e.toObject()) });
  } catch (err) { next(err); }
}

// GET /api/expenses/:id/receipt
async function receiptDownload(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid expense id.');
    const e = await Expense.findById(req.params.id).lean();
    if (!e) return fail(res, 404, 'Expense not found.');
    if (!e.receipt || !e.receipt.storedName) return fail(res, 404, 'This expense has no receipt.');
    const file = path.join(receiptDir(), path.basename(e.receipt.storedName));
    if (!fs.existsSync(file)) return fail(res, 404, 'The receipt file is missing on the server.');
    res.setHeader('Content-Type', e.receipt.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `inline; filename="${e.receipt.filename.replace(/"/g, '')}"`);
    fs.createReadStream(file).pipe(res);
  } catch (err) { next(err); }
}

// DELETE /api/expenses/:id/receipt
async function receiptRemove(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid expense id.');
    const e = await Expense.findById(req.params.id);
    if (!e) return fail(res, 404, 'Expense not found.');
    if (!e.receipt || !e.receipt.storedName) return fail(res, 404, 'This expense has no receipt.');
    const old = e.receipt.storedName;
    e.receipt = null;
    await e.save();
    await removeFile(old);
    res.json({ success: true, data: toDto(e.toObject()) });
  } catch (err) { next(err); }
}

module.exports = {
  zakatQuote,
  categories, categoriesManage, categoryCreate, categoryUpdate, categoryStatus, summary,
  list, getOne, create, update, cancel, approve, reject, receiptUpload, receiptDownload, receiptRemove, toDto,
};
