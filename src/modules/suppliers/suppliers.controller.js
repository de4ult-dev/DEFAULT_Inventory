const mongoose = require('mongoose');
const Supplier = require('./supplier');

function toDto(s) {
  return {
    id: String(s._id),
    name: s.name,
    type: s.type,
    defaultCurrency: s.defaultCurrency,
    city: s.city || '',
    phone: s.phone || '',
    address: s.address || '',
    notes: s.notes || '',
    balanceUsd: s.balances?.usd || 0, // المستحق للمورد
    balanceKz: s.balances?.kz || 0,
    isActive: s.isActive,
    status: s.isActive ? 'Active' : 'Inactive',
    createdAt: s.createdAt,
  };
}

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// GET /api/suppliers?search=&status=active|inactive&type=LOCAL|EXTERNAL
async function list(req, res, next) {
  try {
    const { search, status = 'all', type } = req.query;
    const q = {};
    if (status === 'active') q.isActive = true;
    if (status === 'inactive') q.isActive = false;
    if (['LOCAL', 'EXTERNAL'].includes(type)) q.type = type;
    if (search) {
      const rx = new RegExp(esc(search), 'i');
      q.$or = [{ name: rx }, { city: rx }, { phone: rx }];
    }
    const rows = await Supplier.find(q).sort({ name: 1 }).lean();
    res.json({ success: true, total: rows.length, data: rows.map(toDto) });
  } catch (e) { next(e); }
}

async function getOne(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid supplier id.');
    const s = await Supplier.findById(req.params.id).lean();
    if (!s) return fail(res, 404, 'Supplier not found.');
    res.json({ success: true, data: toDto(s) });
  } catch (e) { next(e); }
}

// POST /api/suppliers  body: { name, city, phone, address, notes, type, defaultCurrency }
async function create(req, res, next) {
  try {
    const b = req.body || {};
    if (!b.name || !String(b.name).trim()) return fail(res, 400, 'Supplier name is required.');
    const type = b.type === 'EXTERNAL' ? 'EXTERNAL' : 'LOCAL';
    const defaultCurrency = ['USD', 'Kz'].includes(b.defaultCurrency)
      ? b.defaultCurrency
      : type === 'EXTERNAL' ? 'USD' : 'Kz';
    const s = await Supplier.create({
      name: b.name,
      type,
      defaultCurrency,
      city: b.city || '',
      phone: b.phone || '',
      address: b.address || '',
      notes: b.notes || '',
    });
    res.status(201).json({ success: true, data: toDto(s.toObject()) });
  } catch (e) { next(e); }
}

// PUT /api/suppliers/:id  (الرصيد ما بيتعدلش من هنا)
async function update(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid supplier id.');
    const b = req.body || {};
    const s = await Supplier.findById(req.params.id);
    if (!s) return fail(res, 404, 'Supplier not found.');
    for (const f of ['name', 'city', 'phone', 'address', 'notes']) {
      if (b[f] !== undefined) s[f] = b[f];
    }
    if (['LOCAL', 'EXTERNAL'].includes(b.type)) s.type = b.type;
    if (['USD', 'Kz'].includes(b.defaultCurrency)) s.defaultCurrency = b.defaultCurrency;
    await s.save();
    res.json({ success: true, data: toDto(s.toObject()) });
  } catch (e) { next(e); }
}

async function setStatus(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid supplier id.');
    const { isActive } = req.body || {};
    if (typeof isActive !== 'boolean') return fail(res, 400, 'isActive (true/false) is required.');
    const s = await Supplier.findByIdAndUpdate(req.params.id, { isActive }, { new: true }).lean();
    if (!s) return fail(res, 404, 'Supplier not found.');
    res.json({ success: true, data: toDto(s) });
  } catch (e) { next(e); }
}

module.exports = { list, getOne, create, update, setStatus };
