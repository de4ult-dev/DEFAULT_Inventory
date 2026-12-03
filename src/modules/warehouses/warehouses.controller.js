const mongoose = require('mongoose');
const Warehouse = require('./warehouse');
const WarehouseStock = require('./warehouseStock');
const Product = require('../inventory/product');
const StockMove = require('../inventory/stockMove');
const { ensureDefault, blockedIds, canUseWarehouse } = require('./warehouses.core');
const { getNextSequence } = require('../../shared/services/sequence.service');
const { logAudit } = require('../../shared/services/audit.service');
const { toDecimal } = require('../../shared/utils/money');

const denied = (res) => res.status(403).json({ success: false, message: 'You do not have access to this warehouse.' });
const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const n2 = (d) => toDecimal(d).toDecimalPlaces(2).toNumber();
const n6 = (d) => toDecimal(d).toDecimalPlaces(6).toNumber();

// Per product quantities of one warehouse: { productId -> { available, damaged } }.
// Default warehouse = product total minus all other warehouses.
async function stockMap(wh) {
  const rows = await WarehouseStock.find({}).lean();
  const others = {};
  for (const r of rows) {
    const k = String(r.productId);
    others[k] = others[k] || { available: toDecimal(0), damaged: toDecimal(0) };
    others[k].available = others[k].available.plus(r.available || 0);
    others[k].damaged = others[k].damaged.plus(r.damaged || 0);
  }
  const out = {};
  if (wh.isDefault) {
    const products = await Product.find({}).lean();
    for (const p of products) {
      const o = others[String(p._id)] || { available: toDecimal(0), damaged: toDecimal(0) };
      const a = toDecimal(p.stock.available || 0).minus(o.available);
      const d = toDecimal(p.stock.damaged || 0).minus(o.damaged);
      if (a.gt(0) || d.gt(0)) out[String(p._id)] = { product: p, available: a, damaged: d };
    }
  } else {
    const mine = rows.filter((r) => String(r.warehouseId) === String(wh._id) && ((r.available || 0) > 0 || (r.damaged || 0) > 0));
    const products = await Product.find({ _id: { $in: mine.map((r) => r.productId) } }).lean();
    const pm = Object.fromEntries(products.map((p) => [String(p._id), p]));
    for (const r of mine) if (pm[String(r.productId)]) out[String(r.productId)] = { product: pm[String(r.productId)], available: toDecimal(r.available || 0), damaged: toDecimal(r.damaged || 0) };
  }
  return out;
}

// Value is per currency (product currency), never summed across currencies.
function summarize(map) {
  const items = Object.values(map);
  const value = { usd: toDecimal(0), kz: toDecimal(0) };
  let available = toDecimal(0); let damaged = toDecimal(0);
  for (const it of items) {
    const v = it.available.plus(it.damaged).times(it.product.cost || 0);
    if (it.product.currency === 'USD') value.usd = value.usd.plus(v); else value.kz = value.kz.plus(v);
    available = available.plus(it.available); damaged = damaged.plus(it.damaged);
  }
  return { items: items.length, available: n6(available), damaged: n6(damaged), value: { usd: n2(value.usd), kz: n2(value.kz) } };
}

const toDto = (w, sum = null) => ({
  id: String(w._id), code: w.code, name: w.name, location: w.location || '', notes: w.notes || '',
  isDefault: !!w.isDefault, isActive: w.isActive, status: w.isActive ? 'Active' : 'Inactive',
  ...(sum ? { stock: sum } : {}), createdAt: w.createdAt,
});

// GET /api/warehouses?search=&status=active|inactive
async function list(req, res, next) {
  try {
    await ensureDefault();
    const q = {};
    if (String(req.query.status).toLowerCase() === 'active') q.isActive = true;
    if (String(req.query.status).toLowerCase() === 'inactive') q.isActive = false;
    if (req.query.search) { const rx = new RegExp(esc(req.query.search), 'i'); q.$or = [{ name: rx }, { code: rx }, { location: rx }]; }
    const blocked = blockedIds(req.user);
    if (blocked.length) q._id = { $nin: blocked };
    const rows = await Warehouse.find(q).sort({ isDefault: -1, name: 1 }).lean();
    const data = [];
    for (const w of rows) data.push(toDto(w, summarize(await stockMap(w))));
    res.json({ success: true, total: data.length, data });
  } catch (e) { next(e); }
}

async function getOne(req, res, next) {
  try {
    await ensureDefault();
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid warehouse id.');
    const w = await Warehouse.findById(req.params.id).lean();
    if (!w) return fail(res, 404, 'Warehouse not found.');
    if (!canUseWarehouse(req.user, w._id)) return denied(res);
    res.json({ success: true, data: toDto(w, summarize(await stockMap(w))) });
  } catch (e) { next(e); }
}

// POST /api/warehouses { name, location?, notes? }
async function create(req, res, next) {
  try {
    await ensureDefault();
    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (!name) return fail(res, 400, 'Warehouse name is required.');
    if (await Warehouse.exists({ name: new RegExp(`^${esc(name)}$`, 'i') })) return fail(res, 400, 'A warehouse with this name already exists.');
    const code = await getNextSequence('WAREHOUSE', 'WH');
    const w = await Warehouse.create({ code, name, location: String(b.location || '').trim(), notes: String(b.notes || '').trim(), createdBy: req.user._id });
    await logAudit({ entityType: 'Warehouse', entityId: w._id, entityNumber: w.code, action: 'CREATE', after: { name: w.name }, performedBy: req.user._id });
    res.status(201).json({ success: true, data: toDto(w.toObject(), summarize({})) });
  } catch (e) { next(e); }
}

// PUT /api/warehouses/:id { name?, location?, notes? }
async function update(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid warehouse id.');
    const w = await Warehouse.findById(req.params.id);
    if (!w) return fail(res, 404, 'Warehouse not found.');
    if (!canUseWarehouse(req.user, w._id)) return denied(res);
    const b = req.body || {};
    const before = { name: w.name, location: w.location, notes: w.notes };
    if (b.name !== undefined) {
      const name = String(b.name).trim();
      if (!name) return fail(res, 400, 'Warehouse name is required.');
      if (await Warehouse.exists({ _id: { $ne: w._id }, name: new RegExp(`^${esc(name)}$`, 'i') })) return fail(res, 400, 'A warehouse with this name already exists.');
      w.name = name;
    }
    if (b.location !== undefined) w.location = String(b.location).trim();
    if (b.notes !== undefined) w.notes = String(b.notes).trim();
    await w.save();
    await logAudit({ entityType: 'Warehouse', entityId: w._id, entityNumber: w.code, action: 'UPDATE', before, after: { name: w.name, location: w.location, notes: w.notes }, performedBy: req.user._id });
    res.json({ success: true, data: toDto(w.toObject(), summarize(await stockMap(w))) });
  } catch (e) { next(e); }
}

// PATCH /api/warehouses/:id/status { isActive }  (never deleted; the default one stays on; one that still holds stock stays on)
async function setStatus(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid warehouse id.');
    const b = req.body || {};
    if (typeof b.isActive !== 'boolean') return fail(res, 400, 'isActive (true or false) is required.');
    const w = await Warehouse.findById(req.params.id);
    if (!w) return fail(res, 404, 'Warehouse not found.');
    if (!canUseWarehouse(req.user, w._id)) return denied(res);
    if (!b.isActive) {
      if (w.isDefault) return fail(res, 400, 'The main warehouse cannot be switched off.');
      const s = summarize(await stockMap(w));
      if (s.available > 0 || s.damaged > 0) return fail(res, 409, 'This warehouse still holds stock. Move it out first.');
    }
    const before = { isActive: w.isActive };
    w.isActive = b.isActive;
    await w.save();
    await logAudit({ entityType: 'Warehouse', entityId: w._id, entityNumber: w.code, action: 'UPDATE', before, after: { isActive: w.isActive }, performedBy: req.user._id });
    res.json({ success: true, data: toDto(w.toObject()) });
  } catch (e) { next(e); }
}

// GET /api/warehouses/:id/stock?search=&bucket=available|damaged
async function stock(req, res, next) {
  try {
    await ensureDefault();
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid warehouse id.');
    const w = await Warehouse.findById(req.params.id).lean();
    if (!w) return fail(res, 404, 'Warehouse not found.');
    if (!canUseWarehouse(req.user, w._id)) return denied(res);
    const map = await stockMap(w);
    let items = Object.values(map);
    if (req.query.search) { const rx = new RegExp(esc(req.query.search), 'i'); items = items.filter((i) => rx.test(i.product.name) || rx.test(i.product.sku)); }
    const bk = String(req.query.bucket || '').toLowerCase();
    if (bk === 'available') items = items.filter((i) => i.available.gt(0));
    if (bk === 'damaged') items = items.filter((i) => i.damaged.gt(0));
    items.sort((a, b) => String(a.product.name).localeCompare(String(b.product.name)));
    res.json({
      success: true,
      warehouse: toDto(w),
      summary: summarize(Object.fromEntries(items.map((i) => [String(i.product._id), i]))),
      total: items.length,
      data: items.map((i) => ({
        productId: String(i.product._id), sku: i.product.sku, name: i.product.name, category: i.product.category,
        currency: i.product.currency, cost: i.product.cost, available: n6(i.available), damaged: n6(i.damaged),
        value: n2(i.available.plus(i.damaged).times(i.product.cost || 0)),
      })),
    });
  } catch (e) { next(e); }
}

// GET /api/warehouses/:id/movements?productId=&direction=in|out&from=&to=&limit=
async function movements(req, res, next) {
  try {
    const def = await ensureDefault();
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid warehouse id.');
    const w = await Warehouse.findById(req.params.id).lean();
    if (!w) return fail(res, 404, 'Warehouse not found.');
    if (!canUseWarehouse(req.user, w._id)) return denied(res);
    const q = w.isDefault ? { $or: [{ warehouseId: null }, { warehouseId: w._id }] } : { warehouseId: w._id };
    if (req.query.productId) { if (!validId(req.query.productId)) return fail(res, 400, 'Invalid productId.'); q.productId = req.query.productId; }
    const d = String(req.query.direction || '').toUpperCase();
    if (['IN', 'OUT'].includes(d)) q.direction = d;
    const range = {};
    if (req.query.from && !isNaN(new Date(req.query.from))) range.$gte = new Date(req.query.from);
    if (req.query.to && !isNaN(new Date(req.query.to))) range.$lte = new Date(req.query.to);
    if (Object.keys(range).length) q.date = range;
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 200, 1), 1000);
    const rows = await StockMove.find(q).sort({ date: -1, createdAt: -1 }).limit(limit).lean();
    const prods = await Product.find({ _id: { $in: rows.map((r) => r.productId) } }).select('sku name').lean();
    const pm = Object.fromEntries(prods.map((p) => [String(p._id), p]));
    res.json({
      success: true, total: rows.length, warehouse: toDto(w), defaultWarehouseId: String(def._id),
      data: rows.map((m) => ({
        id: String(m._id), date: m.date, direction: m.direction, bucket: m.stockBucket, quantity: m.quantity,
        productId: String(m.productId), sku: (pm[String(m.productId)] || {}).sku || '', product: (pm[String(m.productId)] || {}).name || '',
        unitCost: m.unitCost, currency: m.currency, referenceType: m.referenceType, reference: m.referenceNumber, reason: m.reason,
      })),
    });
  } catch (e) { next(e); }
}

module.exports = { list, getOne, create, update, setStatus, stock, movements, toDto, stockMap, summarize };
