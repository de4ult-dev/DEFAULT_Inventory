const mongoose = require('mongoose');
const StockOpening = require('./stockOpening');
const svc = require('./stockOpenings.service');
const { assertWarehouseAccessOrDefault } = require('../warehouses/warehouses.core');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');

// Units and value at cost, split by currency. Nothing is ever converted or summed across the two.
function summarize(items) {
  let units = 0;
  let valueUsd = 0;
  let valueKz = 0;
  for (const i of items) {
    units += Number(i.quantity) || 0;
    const v = (Number(i.quantity) || 0) * (Number(i.unitCost) || 0);
    if (i.currency === 'USD') valueUsd += v; else valueKz += v;
  }
  const r2 = (n) => Math.round(n * 100) / 100;
  return { units: r2(units), valueUsd: r2(valueUsd), valueKz: r2(valueKz) };
}

const toDto = (o) => ({
  id: String(o._id),
  number: o.number || null,
  reference: o.reference || '',
  status: o.status,
  warehouseId: o.warehouseId ? String(o.warehouseId) : null,
  date: day(o.date) || null,
  notes: o.notes || '',
  items: (o.items || []).map((i) => ({
    productId: String(i.productId), sku: i.skuSnapshot, name: i.nameSnapshot,
    quantity: i.quantity, unitCost: i.unitCost, currency: i.currency,
  })),
  itemsCount: (o.items || []).length,
  // The frame's Summary card: total units, and the value at cost per currency, never added together.
  summary: summarize(o.items || []),
  postedAt: o.postedAt || null,
  cancelReason: o.cancelReason || '',
  cancelledAt: o.cancelledAt || null,
});

const wrap = (fn) => async (req, res, next) => {
  try { await fn(req, res); } catch (e) {
    if (e && e.statusCode && e.statusCode < 500) return fail(res, e.statusCode, e.message);
    return next(e);
  }
};
const idOk = (req, res) => (validId(req.params.id) ? true : (fail(res, 400, 'Invalid id.'), false));
// A blocked warehouse is a 403 for everything on the document.
const access = (req, doc) => assertWarehouseAccessOrDefault(req.user, doc.warehouseId || null);

// GET /api/stock-openings?status=&warehouseId=
const list = wrap(async (req, res) => {
  const q = {};
  const s = String(req.query.status || '').toUpperCase();
  if (['DRAFT', 'POSTED', 'CANCELLED'].includes(s)) q.status = s;
  if (req.query.warehouseId) {
    if (!validId(req.query.warehouseId)) return fail(res, 400, 'Invalid warehouseId.');
    q.warehouseId = req.query.warehouseId;
  }
  const rows = await StockOpening.find(q).sort({ createdAt: -1 }).lean();
  const visible = [];
  for (const r of rows) {
    try { await access(req, r); visible.push(r); } catch (e) { if (e.statusCode !== 403) throw e; }
  }
  res.json({ success: true, total: visible.length, data: visible.map(toDto) });
});

const getOne = wrap(async (req, res) => {
  if (!idOk(req, res)) return;
  const o = await StockOpening.findById(req.params.id).lean();
  if (!o) return fail(res, 404, 'Opening stock document not found.');
  await access(req, o);
  res.json({ success: true, data: toDto(o) });
});

// POST /api/stock-openings  { warehouseId?, items:[{productId, quantity, unitCost}], date?, notes?, status?: 'DRAFT'|'POSTED' }
// Default is POSTED (stock goes in now). DRAFT saves it with no number and no stock effect.
const create = wrap(async (req, res) => {
  const b = req.body || {};
  if (b.status !== undefined && !['DRAFT', 'POSTED'].includes(b.status)) return fail(res, 400, 'status must be DRAFT or POSTED.');
  if (b.warehouseId && !validId(b.warehouseId)) return fail(res, 400, 'Invalid warehouseId.');
  await assertWarehouseAccessOrDefault(req.user, b.warehouseId || null);
  const doc = await svc.createOpening(b, { performedBy: req.user._id, post: b.status !== 'DRAFT' });
  res.status(201).json({ success: true, data: toDto(doc.toObject()) });
});

const update = wrap(async (req, res) => {
  if (!idOk(req, res)) return;
  const b = req.body || {};
  if (b.warehouseId && !validId(b.warehouseId)) return fail(res, 400, 'Invalid warehouseId.');
  const cur = await StockOpening.findById(req.params.id).lean();
  if (!cur) return fail(res, 404, 'Opening stock document not found.');
  await access(req, cur);
  await assertWarehouseAccessOrDefault(req.user, b.warehouseId || null);
  const doc = await svc.updateOpening(req.params.id, b, { performedBy: req.user._id });
  res.json({ success: true, data: toDto(doc.toObject()) });
});

const post = wrap(async (req, res) => {
  if (!idOk(req, res)) return;
  const cur = await StockOpening.findById(req.params.id).lean();
  if (!cur) return fail(res, 404, 'Opening stock document not found.');
  await access(req, cur);
  const date = req.body && req.body.date && !isNaN(new Date(req.body.date)) ? new Date(req.body.date) : null;
  const doc = await svc.postDraft(req.params.id, { performedBy: req.user._id, date });
  res.status(201).json({ success: true, data: toDto(doc.toObject()) });
});

const discard = wrap(async (req, res) => {
  if (!idOk(req, res)) return;
  const cur = await StockOpening.findById(req.params.id).lean();
  if (!cur) return fail(res, 404, 'Opening stock document not found.');
  await access(req, cur);
  const doc = await svc.discardDraft(req.params.id, { performedBy: req.user._id });
  res.json({ success: true, data: toDto(doc.toObject()) });
});

const cancel = wrap(async (req, res) => {
  if (!idOk(req, res)) return;
  const cur = await StockOpening.findById(req.params.id).lean();
  if (!cur) return fail(res, 404, 'Opening stock document not found.');
  await access(req, cur);
  const doc = await svc.cancelOpening(req.params.id, { reason: (req.body && req.body.reason) || '', performedBy: req.user._id });
  res.json({ success: true, data: toDto(doc.toObject()) });
});

module.exports = { list, getOne, create, update, post, discard, cancel };
