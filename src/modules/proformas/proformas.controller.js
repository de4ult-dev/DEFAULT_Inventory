const mongoose = require('mongoose');
const Proforma = require('./proforma');
const { createProforma, updateProforma, cancelProforma, convertProforma } = require('./proformas.service');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
const LABEL = { DRAFT: 'Draft', CONVERTING: 'Draft', CONVERTED: 'Converted', CANCELLED: 'Cancelled', EXPIRED: 'Expired' };

function effectiveStatus(p) {
  if (p.status === 'DRAFT' && p.validUntil && new Date(p.validUntil).getTime() < Date.now()) return 'EXPIRED';
  return p.status;
}

function toDto(p, withItems = false) {
  const st = effectiveStatus(p);
  const dto = {
    id: String(p._id),
    number: p.number,
    customerId: p.customerId ? String(p.customerId) : null,
    customer: p.customerNameSnapshot,
    walkIn: !p.customerId,
    priceList: p.priceList,
    date: day(p.date),
    validUntil: day(p.validUntil),
    total: { usd: p.totals.usd, kz: p.totals.kz },
    status: LABEL[st] || st,
    rawStatus: p.status,
    invoiceId: p.invoiceId ? String(p.invoiceId) : null,
    invoiceNumber: p.invoiceNumber || '',
    notes: p.notes || '',
    cancelReason: p.cancelReason || '',
    itemsCount: (p.items || []).length,
  };
  if (withItems) {
    dto.items = (p.items || []).map((i) => ({
      productId: String(i.productId), sku: i.skuSnapshot, name: i.nameSnapshot,
      quantity: i.quantity, unitPrice: i.unitPrice, currency: i.currency, lineTotal: i.lineTotal,
    }));
  }
  return dto;
}

const parseDate = (v) => (v && !isNaN(new Date(v)) ? new Date(v) : null);

function checkItems(items) {
  if (!Array.isArray(items) || items.length === 0) return 'Proforma must contain at least one item.';
  for (const it of items) {
    if (!it || !validId(it.productId)) return 'Each item needs a valid productId.';
    if (!(Number(it.quantity) > 0)) return 'Each item needs a quantity greater than zero.';
  }
  return null;
}
const cleanItems = (items) => items.map((i) => ({ productId: i.productId, quantity: i.quantity, unitPrice: i.unitPrice }));

// GET /api/proformas?search=&status=draft|converted|cancelled|expired&customerId=
async function list(req, res, next) {
  try {
    const { search, status, customerId } = req.query;
    const q = {};
    if (customerId && validId(customerId)) q.customerId = customerId;
    if (search) {
      const rx = new RegExp(esc(search), 'i');
      q.$or = [{ number: rx }, { customerNameSnapshot: rx }, { invoiceNumber: rx }];
    }
    const rows = await Proforma.find(q).sort({ date: -1, createdAt: -1 }).lean();
    let data = rows.map((r) => toDto(r));
    const s = String(status || '').toUpperCase();
    if (LABEL[s]) data = data.filter((d) => d.status === LABEL[s]);
    res.json({ success: true, total: data.length, data });
  } catch (e) { next(e); }
}

async function getOne(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid proforma id.');
    const p = await Proforma.findById(req.params.id).lean();
    if (!p) return fail(res, 404, 'Proforma not found.');
    res.json({ success: true, data: toDto(p, true) });
  } catch (e) { next(e); }
}

// POST /api/proformas  body: { customerId?, priceList?, items:[{productId, quantity, unitPrice?}], validUntil?, notes? }
async function create(req, res, next) {
  try {
    const b = req.body || {};
    if (b.customerId && !validId(b.customerId)) return fail(res, 400, 'Invalid customerId.');
    const bad = checkItems(b.items);
    if (bad) return fail(res, 400, bad);
    if (b.validUntil && !parseDate(b.validUntil)) return fail(res, 400, 'Invalid validUntil date.');
    const doc = await createProforma({
      customerId: b.customerId || null,
      priceList: b.priceList || null,
      items: cleanItems(b.items),
      validUntil: parseDate(b.validUntil),
      notes: b.notes || '',
      performedBy: req.user._id,
      userRole: req.user.role,
    });
    res.status(201).json({ success: true, data: toDto(doc, true) });
  } catch (e) { next(e); }
}

// PUT /api/proformas/:id  (draft only) any of: customerId, priceList, items, validUntil, notes
async function update(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid proforma id.');
    const b = req.body || {};
    if (b.customerId && !validId(b.customerId)) return fail(res, 400, 'Invalid customerId.');
    if (b.items !== undefined) {
      const bad = checkItems(b.items);
      if (bad) return fail(res, 400, bad);
    }
    if (b.validUntil && !parseDate(b.validUntil)) return fail(res, 400, 'Invalid validUntil date.');
    const doc = await updateProforma({
      id: req.params.id,
      customerId: b.customerId,
      priceList: b.priceList,
      items: b.items !== undefined ? cleanItems(b.items) : undefined,
      validUntil: b.validUntil === undefined ? undefined : parseDate(b.validUntil),
      notes: b.notes,
      performedBy: req.user._id,
      userRole: req.user.role,
    });
    res.json({ success: true, data: toDto(doc, true) });
  } catch (e) { next(e); }
}

// POST /api/proformas/:id/cancel  body: { reason? }
async function cancel(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid proforma id.');
    const doc = await cancelProforma({ id: req.params.id, reason: (req.body || {}).reason, performedBy: req.user._id });
    res.json({ success: true, data: toDto(doc) });
  } catch (e) { next(e); }
}

// POST /api/proformas/:id/convert  body: { payments?:[{cashboxId, amount, currency?}], notes? }
async function convert(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid proforma id.');
    const b = req.body || {};
    const payments = Array.isArray(b.payments) ? b.payments : [];
    for (const p of payments) {
      if (!p || !validId(p.cashboxId)) return fail(res, 400, 'Each payment needs a valid cashboxId.');
    }
    const out = await convertProforma({
      id: req.params.id,
      payments,
      notes: b.notes || '',
      performedBy: req.user._id,
      userRole: req.user.role,
    });
    res.json({
      success: true,
      data: { proforma: toDto(out.proforma), invoiceId: String(out.invoice._id), invoiceNumber: out.invoice.number },
    });
  } catch (e) { next(e); }
}

module.exports = { list, getOne, create, update, cancel, convert };
