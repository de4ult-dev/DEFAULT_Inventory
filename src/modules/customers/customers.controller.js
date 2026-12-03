const mongoose = require('mongoose');
const Customer = require('./customer');
const { getNextSequence } = require('../../shared/services/sequence.service');
const { createOpeningBalance } = require('../opening-balances/openingBalances.service');

// شكل الرد اللي صفحة Customers في الفرونت محتاجاه
function toDto(c) {
  return {
    id: String(c._id),
    code: c.code || '',
    name: c.name,
    nameAr: c.nameAr || '',
    company: c.company || '',
    email: c.email || '',
    phone: c.phone || '',
    city: c.city || '',
    address: c.address || '',
    tin: c.taxId || '',
    notes: c.notes || '',
    type: c.type,
    balanceUsd: c.balances?.usd || 0,
    balanceKz: c.balances?.kz || 0,
    creditUsd: c.creditBalances?.usd || 0,
    creditKz: c.creditBalances?.kz || 0,
    creditLimitUsd: c.creditLimits?.usd ?? null,
    creditLimitKz: c.creditLimits?.kz ?? null,
    isActive: c.isActive,
    status: c.isActive ? 'Active' : 'Inactive',
    createdAt: c.createdAt,
  };
}


// The newest invoice, collection or return date per customer, as a yyyy-mm-dd string.
async function lastActivityBy(ids) {
  if (!ids.length) return new Map();
  const Invoice = require('../invoices/invoice');
  const Collection = require('../collections/collection');
  const ReturnInvoice = require('../returns/returnInvoice');
  const rows = await Promise.all([
    Invoice.aggregate([{ $match: { customerId: { $in: ids } } }, { $group: { _id: '$customerId', at: { $max: '$date' } } }]),
    Collection.aggregate([{ $match: { customerId: { $in: ids } } }, { $group: { _id: '$customerId', at: { $max: '$date' } } }]),
    ReturnInvoice.aggregate([{ $match: { customerId: { $in: ids } } }, { $group: { _id: '$customerId', at: { $max: '$date' } } }]),
  ]);
  const out = new Map();
  for (const list of rows) {
    for (const r of list) {
      if (!r.at) continue;
      const key = String(r._id);
      const cur = out.get(key);
      if (!cur || new Date(r.at) > new Date(cur)) out.set(key, new Date(r.at).toISOString().slice(0, 10));
    }
  }
  return out;
}

// GET /api/customers/summary: the three cards of the Customers screen, each currency apart.
async function summary(req, res, next) {
  try {
    const rows = await Customer.find({ isActive: { $ne: false } }).select('balances').lean();
    const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
    let usd = 0;
    let kz = 0;
    for (const c of rows) { usd += Number(c.balances?.usd) || 0; kz += Number(c.balances?.kz) || 0; }
    res.json({ success: true, data: { count: rows.length, debtUsd: r2(usd), debtKz: r2(kz) } });
  } catch (e) { next(e); }
}

function fail(res, code, message) {
  return res.status(code).json({ success: false, message });
}

// Reads the form's opening balance, either as { usd, kz } or as the two flat fields. Zero means no line at all.
function openingAmounts(b) {
  const src = b.openingBalance && typeof b.openingBalance === 'object' ? b.openingBalance : {};
  const usd = num2(src.usd ?? b.openingBalanceUsd);
  const kz = num2(src.kz ?? b.openingBalanceKz);
  if (Number.isNaN(usd) || Number.isNaN(kz)) return { error: 'The opening balance must be a non-negative number.' };
  if (usd < 0 || kz < 0) return { error: 'The opening balance cannot be negative.' };
  const lines = [];
  if (usd > 0) lines.push({ currency: 'USD', amount: usd });
  if (kz > 0) lines.push({ currency: 'Kz', amount: kz });
  return { lines };
}

function num2(v) {
  if (v === undefined || v === null || String(v).trim() === '') return 0;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isNaN(n) ? NaN : n;
}

function parseLimit(v) {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(String(v).replace(/,/g, ''));
  if (Number.isNaN(n) || n < 0) return NaN;
  return n;
}

function validId(id) {
  return mongoose.Types.ObjectId.isValid(id);
}

// GET /api/customers?search=&status=active|inactive|all&type=CASH|CREDIT|WHOLESALE
async function list(req, res, next) {
  try {
    const { search = '', status = 'all', type } = req.query;
    const q = {};
    if (status === 'active') q.isActive = true;
    if (status === 'inactive') q.isActive = false;
    if (['CASH', 'CREDIT', 'WHOLESALE'].includes(String(type || '').toUpperCase())) q.type = String(type).toUpperCase();
    if (search) {
      const rx = new RegExp(String(search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      q.$or = [{ name: rx }, { nameAr: rx }, { company: rx }, { phone: rx }, { city: rx }, { email: rx }, { code: rx }];
    }
    const rows = await Customer.find(q).sort({ name: 1 }).lean();
    // Last activity: the newest dated document of the customer. The frame shows it as a column.
    const last = await lastActivityBy(rows.map((r) => r._id));
    res.json({ success: true, total: rows.length, data: rows.map((r) => ({ ...toDto(r), lastActivity: last.get(String(r._id)) || null })) });
  } catch (e) { next(e); }
}

// GET /api/customers/:id
async function getOne(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid customer id.');
    const c = await Customer.findById(req.params.id).lean();
    if (!c) return fail(res, 404, 'Customer not found.');
    res.json({ success: true, data: toDto(c) });
  } catch (e) { next(e); }
}

// GET /api/customers/:id/statement?from=&to=
async function statement(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid customer id.');
    const { from, to } = req.query;
    const data = await Customer.getCustomerStatement(req.params.id, { from, to });
    res.json({ success: true, data });
  } catch (e) { next(e); }
}

// POST /api/customers  (نفس حقول NewCustomer.jsx)
async function create(req, res, next) {
  try {
    const b = req.body || {};
    if (!b.name || !String(b.name).trim()) return fail(res, 400, 'Customer name is required.');
    if (!b.phone || !String(b.phone).trim()) return fail(res, 400, 'Phone is required.');
    if (!b.city || !String(b.city).trim()) return fail(res, 400, 'City is required.');

    const limUsd = parseLimit(b.creditLimitUsd);
    const limKz = parseLimit(b.creditLimitKz);
    if (Number.isNaN(limUsd) || Number.isNaN(limKz)) return fail(res, 400, 'Credit limit must be a positive number.');

    const opening = openingAmounts(b);
    if (opening.error) return fail(res, 400, opening.error);

    const code = b.code && String(b.code).trim()
      ? String(b.code).trim().toUpperCase()
      : await getNextSequence('CUSTOMER', 'CUS');
    const c = await Customer.create({
      code,
      name: b.name,
      nameAr: String(b.nameAr || '').trim().slice(0, 200),
      company: b.company || '',
      email: b.email || '',
      phone: b.phone,
      city: b.city,
      address: b.address || '',
      taxId: b.tin || '',
      notes: b.notes || '',
      type: ['CASH', 'CREDIT', 'WHOLESALE'].includes(b.type) ? b.type : 'CASH',
      creditLimits: { usd: limUsd, kz: limKz },
    });
    // The new-customer form's opening balance: what the customer already owes us, per currency, never converted.
    for (const line of opening.lines) {
      await createOpeningBalance({ kind: 'CUSTOMER', partyId: c._id, currency: line.currency, amount: line.amount, direction: 'DEBIT', performedBy: req.user?._id || null });
    }
    const fresh = await Customer.findById(c._id).lean();
    res.status(201).json({ success: true, data: toDto(fresh) });
  } catch (e) { next(e); }
}

// PUT /api/customers/:id
async function update(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid customer id.');
    const b = req.body || {};
    const c = await Customer.findById(req.params.id);
    if (!c) return fail(res, 404, 'Customer not found.');

    for (const f of ['name', 'nameAr', 'company', 'email', 'phone', 'city', 'address', 'notes']) {
      if (b[f] !== undefined) c[f] = b[f];
    }
    if (b.tin !== undefined) c.taxId = b.tin;
    if (['CASH', 'CREDIT', 'WHOLESALE'].includes(b.type)) c.type = b.type;
    if (b.creditLimitUsd !== undefined) {
      const v = parseLimit(b.creditLimitUsd);
      if (Number.isNaN(v)) return fail(res, 400, 'Credit limit (USD) must be a positive number.');
      c.creditLimits.usd = v;
    }
    if (b.creditLimitKz !== undefined) {
      const v = parseLimit(b.creditLimitKz);
      if (Number.isNaN(v)) return fail(res, 400, 'Credit limit (Kz) must be a positive number.');
      c.creditLimits.kz = v;
    }
    await c.save();
    res.json({ success: true, data: toDto(c.toObject()) });
  } catch (e) { next(e); }
}

// PATCH /api/customers/:id/status  body: { isActive: true|false }
async function setStatus(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid customer id.');
    const { isActive } = req.body || {};
    if (typeof isActive !== 'boolean') return fail(res, 400, 'isActive (true/false) is required.');
    const c = await Customer.findByIdAndUpdate(req.params.id, { isActive }, { new: true }).lean();
    if (!c) return fail(res, 404, 'Customer not found.');
    res.json({ success: true, data: toDto(c) });
  } catch (e) { next(e); }
}

module.exports = { list, getOne, summary, statement, create, update, setStatus };
