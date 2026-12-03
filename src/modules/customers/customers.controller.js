const mongoose = require('mongoose');
const Customer = require('./customer');

// شكل الرد اللي صفحة Customers في الفرونت محتاجاه
function toDto(c) {
  return {
    id: String(c._id),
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

function fail(res, code, message) {
  return res.status(code).json({ success: false, message });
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

// GET /api/customers?search=&status=active|inactive|all
async function list(req, res, next) {
  try {
    const { search = '', status = 'all' } = req.query;
    const q = {};
    if (status === 'active') q.isActive = true;
    if (status === 'inactive') q.isActive = false;
    if (search) {
      const rx = new RegExp(String(search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      q.$or = [{ name: rx }, { nameAr: rx }, { company: rx }, { phone: rx }, { city: rx }, { email: rx }];
    }
    const rows = await Customer.find(q).sort({ name: 1 }).lean();
    res.json({ success: true, total: rows.length, data: rows.map(toDto) });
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

    const c = await Customer.create({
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
    res.status(201).json({ success: true, data: toDto(c.toObject()) });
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

module.exports = { list, getOne, statement, create, update, setStatus };
