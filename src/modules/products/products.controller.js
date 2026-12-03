const mongoose = require('mongoose');
const Product = require('../inventory/product');
const {
  receiveStock,
  getProductStockLedger,
  getInventoryValuation,
} = require('../inventory/inventory.service');

const { loadLowStock, lowStockThreshold } = require('../settings/settings.service');

function toDto(p) {
  const stock = p.stock?.available || 0;
  return {
    id: String(p._id),
    name: p.name,
    nameAr: p.nameAr || '',
    sku: p.sku,
    category: p.category || 'General',
    currency: p.currency,
    stock,
    damaged: p.stock?.damaged || 0,
    cost: p.cost || 0,
    price: p.prices?.cash || 0, // العمود Price في الفرونت = سعر الكاش
    prices: {
      cash: p.prices?.cash || 0,
      credit: p.prices?.credit || 0,
      wholesale: p.prices?.wholesale || 0,
    },
    isActive: p.isActive,
    status: p.isActive ? 'Active' : 'Inactive',
    lowStock: stock <= lowStockThreshold(),
    createdAt: p.createdAt,
  };
}

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function num(v, def = 0) {
  if (v === undefined || v === null || String(v).trim() === '') return def;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isNaN(n) ? NaN : n;
}

// GET /api/products?category=&search=&status=active|inactive|all&lowStock=true
async function list(req, res, next) {
  try {
    const { category, search, status = 'all', lowStock } = req.query;
    await loadLowStock();
    const q = {};
    if (category && category !== 'All') q.category = category;
    if (status === 'active') q.isActive = true;
    if (status === 'inactive') q.isActive = false;
    if (lowStock === 'true') q['stock.available'] = { $lte: lowStockThreshold() };
    if (search) {
      const rx = new RegExp(esc(search), 'i');
      q.$or = [{ name: rx }, { nameAr: rx }, { sku: rx }, { category: rx }];
    }
    const rows = await Product.find(q).sort({ name: 1 }).lean();
    res.json({ success: true, total: rows.length, data: rows.map(toDto) });
  } catch (e) { next(e); }
}

// GET /api/products/stats  (الكروت اللي فوق الجدول)
async function stats(req, res, next) {
  try {
    const rows = await Product.find({}).select('stock isActive').lean();
    await loadLowStock();
    const val = await getInventoryValuation();
    res.json({
      success: true,
      data: {
        totalProducts: rows.length,
        lowStock: rows.filter((p) => (p.stock?.available || 0) <= lowStockThreshold()).length,
        outOfStock: rows.filter((p) => (p.stock?.available || 0) === 0).length,
        stockValueUsd: val.available.usd,
        stockValueKz: val.available.kz,
      },
    });
  } catch (e) { next(e); }
}

// GET /api/products/categories  (أزرار الفلتر)
async function categories(req, res, next) {
  try {
    const cats = await Product.distinct('category');
    res.json({ success: true, data: cats.filter(Boolean).sort() });
  } catch (e) { next(e); }
}

// GET /api/products/stock-summary  (تاب Stock Summary: ملخص لكل كاتيجوري + إجمالي القيمة)
async function stockSummary(req, res, next) {
  try {
    const rows = await Product.find({ isActive: { $ne: false } }).lean();
    const map = {};
    for (const p of rows) {
      const c = p.category || 'General';
      map[c] = map[c] || { category: c, products: 0, units: 0, damaged: 0, valueUsd: 0, valueKz: 0 };
      const m = map[c];
      m.products += 1;
      m.units += p.stock?.available || 0;
      m.damaged += p.stock?.damaged || 0;
      const v = (p.stock?.available || 0) * (p.cost || 0);
      if (p.currency === 'USD') m.valueUsd += v; else m.valueKz += v;
    }
    const data = Object.values(map).map((m) => ({
      ...m,
      valueUsd: Math.round(m.valueUsd * 100) / 100,
      valueKz: Math.round(m.valueKz * 100) / 100,
    }));
    const valuation = await getInventoryValuation();
    res.json({ success: true, data: { byCategory: data, valuation } });
  } catch (e) { next(e); }
}

async function getOne(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid product id.');
    await loadLowStock();
    const p = await Product.findById(req.params.id).lean();
    if (!p) return fail(res, 404, 'Product not found.');
    res.json({ success: true, data: toDto(p) });
  } catch (e) { next(e); }
}

// GET /api/products/:id/ledger
async function ledger(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid product id.');
    const { from, to, limit } = req.query;
    const data = await getProductStockLedger(req.params.id, { from, to, limit });
    res.json({ success: true, data });
  } catch (e) { next(e); }
}

// POST /api/products
// body: { name, sku, category, currency:'USD'|'Kz', cost, price | prices:{cash,credit,wholesale}, openingStock }
async function create(req, res, next) {
  try {
    const b = req.body || {};
    if (!b.name || !String(b.name).trim()) return fail(res, 400, 'Product name is required.');
    if (!b.sku || !String(b.sku).trim()) return fail(res, 400, 'SKU is required.');

    const cost = num(b.cost);
    const cash = num(b.prices?.cash ?? b.price);
    const credit = num(b.prices?.credit, cash);
    const wholesale = num(b.prices?.wholesale, cash);
    const opening = num(b.openingStock);
    if ([cost, cash, credit, wholesale, opening].some((n) => Number.isNaN(n) || n < 0)) {
      return fail(res, 400, 'Cost, prices and opening stock must be non-negative numbers.');
    }
    const currency = b.currency === 'USD' ? 'USD' : 'Kz';

    const p = await Product.create({
      name: b.name,
      nameAr: String(b.nameAr || '').trim().slice(0, 200),
      sku: b.sku,
      category: b.category || 'General',
      currency,
      prices: { cash, credit, wholesale },
    });

    if (opening > 0) {
      await receiveStock({
        productId: p._id,
        quantity: opening,
        unitCost: cost,
        currency,
        referenceType: 'OPENING',
        reason: 'Opening stock',
        performedBy: req.user?._id || null,
      });
    }
    const fresh = await Product.findById(p._id).lean();
    res.status(201).json({ success: true, data: toDto(fresh) });
  } catch (e) {
    if (e.code === 11000) return fail(res, 409, 'SKU already exists.');
    next(e);
  }
}

// PUT /api/products/:id  (الاسم/الكاتيجوري/الأسعار فقط. المخزون بيتغير بالمشتريات والفواتير بس)
async function update(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid product id.');
    const b = req.body || {};
    const p = await Product.findById(req.params.id);
    if (!p) return fail(res, 404, 'Product not found.');

    if (b.name !== undefined) p.name = b.name;
    if (b.nameAr !== undefined) p.nameAr = String(b.nameAr || '').trim().slice(0, 200);
    if (b.sku !== undefined) p.sku = b.sku;
    if (b.category !== undefined) p.category = b.category || 'General';

    const src = b.prices || {};
    const map = { cash: src.cash ?? b.price, credit: src.credit, wholesale: src.wholesale };
    for (const k of Object.keys(map)) {
      if (map[k] === undefined) continue;
      const n = num(map[k]);
      if (Number.isNaN(n) || n < 0) return fail(res, 400, `Price (${k}) must be a non-negative number.`);
      p.prices[k] = n;
    }
    await p.save();
    res.json({ success: true, data: toDto(p.toObject()) });
  } catch (e) {
    if (e.code === 11000) return fail(res, 409, 'SKU already exists.');
    next(e);
  }
}

// PATCH /api/products/:id/status  body: { isActive }
async function setStatus(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid product id.');
    const { isActive } = req.body || {};
    if (typeof isActive !== 'boolean') return fail(res, 400, 'isActive (true/false) is required.');
    const p = await Product.findByIdAndUpdate(req.params.id, { isActive }, { new: true }).lean();
    if (!p) return fail(res, 404, 'Product not found.');
    res.json({ success: true, data: toDto(p) });
  } catch (e) { next(e); }
}

module.exports = { list, stats, categories, stockSummary, getOne, ledger, create, update, setStatus };
