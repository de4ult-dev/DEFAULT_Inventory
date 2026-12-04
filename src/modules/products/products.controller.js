const mongoose = require('mongoose');
const Product = require('../inventory/product');
const {
  receiveStock,
  getProductStockLedger,
  getInventoryValuation,
} = require('../inventory/inventory.service');

const { loadLowStock, lowStockThreshold } = require('../settings/settings.service');
const upload = require('../../shared/upload/files');
const { logAudit } = require('../../shared/services/audit.service');
const StockMove = require('../inventory/stockMove');
const Warehouse = require('../warehouses/warehouse');

// Product images: JPEG, PNG or WEBP, 5 MB, kept on the server disk and served only through the endpoint below.
const IMAGE_DIR = 'products';
const IMAGE_TYPES = ['jpeg', 'png', 'webp'];

function toDto(p) {
  const stock = p.stock?.available || 0;
  const min = p.minStock === null || p.minStock === undefined ? lowStockThreshold() : p.minStock;
  return {
    id: String(p._id),
    name: p.name,
    nameAr: p.nameAr || '',
    sku: p.sku,
    barcode: p.barcode || '',
    image: p.image && p.image.storedName
      ? {
        url: `/api/products/${p._id}/image`,
        filename: p.image.filename || '',
        mimeType: p.image.mimeType || '',
        size: p.image.size || 0,
        uploadedAt: p.image.uploadedAt || null,
      }
      : null,
    category: p.category || 'General',
    unit: p.unit || '',
    minStock: p.minStock === undefined ? null : p.minStock,
    notes: p.notes || '',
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
    // What the row's stock is worth at cost, in the product's own currency.
    stockValue: Math.round(stock * (p.cost || 0) * 100) / 100,
    isActive: p.isActive,
    status: p.isActive ? 'Active' : 'Inactive',
    lowStock: stock <= min,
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

// GET /api/products?category=&search=&status=active|inactive|all&lowStock=true&outOfStock=true&currency=USD|Kz&stockStatus=all|in|low|out
async function list(req, res, next) {
  try {
    const { category, search, status = 'all', lowStock, outOfStock, currency, stockStatus } = req.query;
    await loadLowStock();
    const q = {};
    if (category && category !== 'All') q.category = category;
    if (status === 'active') q.isActive = true;
    if (status === 'inactive') q.isActive = false;
    if (currency && currency !== 'All') q.currency = currency;
    // The frame's stock status filter: in = anything on hand, low = at or below the minimum, out = none left.
    // stockStatus wins over the older lowStock/outOfStock flags when both are sent.
    let wanted = String(stockStatus || '').toLowerCase();
    if (!wanted || wanted === 'all') {
      if (outOfStock === 'true') wanted = 'out';
      else if (lowStock === 'true') wanted = 'low';
    }
    if (wanted === 'out') {
      q.$or = [{ 'stock.available': { $lte: 0 } }, { 'stock.available': { $exists: false } }];
    } else if (wanted === 'low') {
      // A product's own minimum wins; the global minimum from settings applies to the rest.
      q.$expr = {
        $and: [
          { $gt: [{ $ifNull: ['$stock.available', 0] }, 0] },
          { $lte: [{ $ifNull: ['$stock.available', 0] }, { $ifNull: ['$minStock', lowStockThreshold()] }] },
        ],
      };
    } else if (wanted === 'in') {
      q['stock.available'] = { $gt: 0 };
    }
    if (search) {
      const rx = new RegExp(esc(search), 'i');
      const searchOr = [{ name: rx }, { nameAr: rx }, { sku: rx }, { barcode: rx }, { category: rx }];
      if (q.$or) q.$and = [{ $or: q.$or }, { $or: searchOr }];
      else q.$or = searchOr;
    }
    const rows = await Product.find(q).sort({ name: 1 }).lean();
    res.json({ success: true, total: rows.length, data: rows.map(toDto) });
  } catch (e) { next(e); }
}

// GET /api/products/stats  (الكروت اللي فوق الجدول)
async function stats(req, res, next) {
  try {
    const rows = await Product.find({}).select('stock isActive minStock').lean();
    const globalMin = await loadLowStock();
    const val = await getInventoryValuation();
    res.json({
      success: true,
      data: {
        totalProducts: rows.length,
        lowStock: rows.filter((p) => (p.stock?.available || 0) <= (p.minStock === null || p.minStock === undefined ? globalMin : p.minStock)).length,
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
    const data = toDto(p);
    // The detail frame's "Stock by location" panel: what sits in each warehouse, plus the total.
    data.stockByWarehouse = await stockByWarehouse(p._id);
    res.json({ success: true, data });
  } catch (e) { next(e); }
}

// Which stock movements each of the detail page's tabs shows.
const LEDGER_KINDS = {
  movement: null,
  sales: ['INVOICE', 'RETURN'],
  purchases: ['PURCHASE', 'PURCHASE_RETURN', 'CONTAINER'],
};

// GET /api/products/:id/ledger?from=&to=&limit=&kind=movement|sales|purchases
// Each row carries the warehouse name, who did it, and the balance it left behind.
async function ledger(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid product id.');
    const { from, to, limit, kind } = req.query;
    const wanted = String(kind || 'movement').toLowerCase();
    if (!(wanted in LEDGER_KINDS)) return fail(res, 400, 'kind must be movement, sales or purchases.');
    const data = await getProductStockLedger(req.params.id, { from, to, limit, referenceTypes: LEDGER_KINDS[wanted] });
    // The balance column is the stock after that move, so it is worked out over every move, then the tab's rows
    // keep their own balance.
    const all = wanted === 'movement' ? data : await getProductStockLedger(req.params.id, { from, to, limit: 5000 });
    const allRows = await decorateMoves(all.moves);
    const balanceOf = new Map(allRows.map((r) => [String(r._id), r.balance]));
    const rows = wanted === 'movement'
      ? allRows
      : (await decorateMoves(data.moves)).map((r) => ({ ...r, balance: balanceOf.get(String(r._id)) ?? r.balance }));
    res.json({ success: true, data: { ...data, moves: rows, kind: wanted } });
  } catch (e) { next(e); }
}

// Adds the warehouse and user names, and replays the moves oldest first so each row shows the balance after it.
async function decorateMoves(moves) {
  if (!moves.length) return [];
  const Warehouse = require('../warehouses/warehouse');
  const User = require('../users/user');
  const whIds = [...new Set(moves.map((m) => m.warehouseId).filter(Boolean).map(String))];
  const userIds = [...new Set(moves.map((m) => m.performedBy).filter(Boolean).map(String))];
  const [whs, users] = await Promise.all([
    Warehouse.find({ _id: { $in: whIds } }).select('name').lean(),
    User.find({ _id: { $in: userIds } }).select('fullName name').lean(),
  ]);
  const whName = new Map(whs.map((w) => [String(w._id), w.name]));
  // A move in the main warehouse is stored without a warehouse id, so it is labelled with the main one.
  const mainWh = await Warehouse.findOne({ isDefault: true }).select('name').lean();
  const mainName = mainWh ? mainWh.name : '';
  const userName = new Map(users.map((u) => [String(u._id), u.fullName || u.name || '']));
  const running = { AVAILABLE: 0, DAMAGED: 0 };
  const out = [];
  for (const m of [...moves].reverse()) {
    const bucket = m.stockBucket === 'DAMAGED' ? 'DAMAGED' : 'AVAILABLE';
    running[bucket] += m.direction === 'IN' ? m.quantity : -m.quantity;
    out.push({
      ...m,
      warehouseName: m.warehouseId ? (whName.get(String(m.warehouseId)) || '') : mainName,
      userName: userName.get(String(m.performedBy)) || '',
      balance: Math.round(running[bucket] * 1000000) / 1000000,
    });
  }
  return out.reverse();
}

// Available and damaged per warehouse for one product, as the detail page's location panel shows them.
// The main warehouse keeps no row of its own: it holds whatever the other warehouses do not.
async function stockByWarehouse(productId) {
  const WarehouseStock = require('../warehouses/warehouseStock');
  const Warehouse = require('../warehouses/warehouse');
  const p = await Product.findById(productId).lean();
  const [rows, whs] = await Promise.all([
    WarehouseStock.find({ productId }).lean(),
    Warehouse.find({}).select('name isDefault').lean(),
  ]);
  const names = new Map(whs.map((w) => [String(w._id), w]));
  const out = rows.map((r) => ({
    warehouseId: String(r.warehouseId),
    name: (names.get(String(r.warehouseId)) || {}).name || '',
    available: r.available || 0,
    damaged: r.damaged || 0,
  })).filter((r) => r.available || r.damaged);
  const main = whs.find((w) => w.isDefault);
  if (main) {
    const othersAvail = out.reduce((s, r) => s + r.available, 0);
    const othersDamaged = out.reduce((s, r) => s + r.damaged, 0);
    out.push({
      warehouseId: String(main._id), name: main.name,
      available: Math.round(((p?.stock?.available || 0) - othersAvail) * 1000000) / 1000000,
      damaged: Math.round(((p?.stock?.damaged || 0) - othersDamaged) * 1000000) / 1000000,
    });
  }
  out.sort((a, b) => b.available - a.available);
  return {
    warehouses: out,
    totalAvailable: Math.round(out.reduce((s, r) => s + r.available, 0) * 1000000) / 1000000,
    totalDamaged: Math.round(out.reduce((s, r) => s + r.damaged, 0) * 1000000) / 1000000,
  };
}

// What the audit log keeps of a product: enough to read the row and see what changed, no stock levels.
function productSnapshot(p) {
  return {
    name: p.name,
    nameAr: p.nameAr || '',
    sku: p.sku,
    barcode: p.barcode || '',
    category: p.category || '',
    currency: p.currency,
    cost: p.cost || 0,
    prices: { cash: p.prices?.cash || 0, credit: p.prices?.credit || 0, wholesale: p.prices?.wholesale || 0 },
    isActive: p.isActive !== false,
  };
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
    const minStock = b.minStock === undefined || b.minStock === null || String(b.minStock).trim() === '' ? null : num(b.minStock);
    if (minStock !== null && (Number.isNaN(minStock) || minStock < 0)) return fail(res, 400, 'Minimum stock must be a non-negative number.');
    const currency = b.currency === 'USD' ? 'USD' : 'Kz';

    // The form's Opening stock panel takes a quantity per warehouse. Checked before the product is written, so a
    // bad line never leaves a product behind with its opening stock missing.
    const openingLines = [];
    if (Array.isArray(b.openingStockByWarehouse) && b.openingStockByWarehouse.length) {
      for (const row of b.openingStockByWarehouse) {
        const qty = num(row && row.quantity);
        if (Number.isNaN(qty) || qty < 0) return fail(res, 400, 'Each warehouse opening quantity must be a non-negative number.');
        if (!row || !row.warehouseId || !mongoose.Types.ObjectId.isValid(row.warehouseId)) return fail(res, 400, 'Each opening line needs a valid warehouseId.');
        if (!qty) continue;
        const wh = await Warehouse.findById(row.warehouseId).lean();
        if (!wh) return fail(res, 404, 'Warehouse not found.');
        openingLines.push({ warehouseId: row.warehouseId, quantity: qty });
      }
    }

    const p = await Product.create({
      name: b.name,
      nameAr: String(b.nameAr || '').trim().slice(0, 200),
      sku: b.sku,
      barcode: String(b.barcode || '').trim().slice(0, 64),
      category: b.category || 'General',
      unit: String(b.unit || '').trim().slice(0, 40),
      minStock: b.minStock === undefined || b.minStock === null || String(b.minStock).trim() === '' ? null : num(b.minStock),
      notes: String(b.notes || b.description || '').trim().slice(0, 1000),
      currency,
      prices: { cash, credit, wholesale },
      isActive: b.isActive === false || String(b.status || '').toLowerCase() === 'inactive' ? false : true,
    });

    // Without the per-warehouse panel, one openingStock goes to the default warehouse, which is what every
    // existing caller sends.
    if (openingLines.length) {
      for (const line of openingLines) {
        await receiveStock({
          productId: p._id,
          quantity: line.quantity,
          unitCost: cost,
          currency,
          warehouseId: line.warehouseId,
          referenceType: 'OPENING',
          reason: 'Opening stock',
          performedBy: req.user?._id || null,
        });
      }
    } else if (opening > 0) {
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
    await logAudit({
      entityType: 'Product',
      entityId: fresh._id,
      entityNumber: fresh.sku,
      action: 'CREATE',
      reason: `Product ${fresh.sku} created`,
      after: productSnapshot(fresh),
      performedBy: req.user?._id || null,
    });
    res.status(201).json({ success: true, data: toDto(fresh) });
  } catch (e) {
    if (e.code === 11000) return fail(res, 409, e.keyPattern && e.keyPattern.barcode ? 'Barcode already exists on another product.' : 'SKU already exists.');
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
    const before = productSnapshot(p);

    if (b.name !== undefined) p.name = b.name;
    if (b.nameAr !== undefined) p.nameAr = String(b.nameAr || '').trim().slice(0, 200);
    if (b.sku !== undefined) p.sku = b.sku;
    if (b.barcode !== undefined) p.barcode = String(b.barcode || '').trim().slice(0, 64);
    if (b.category !== undefined) p.category = b.category || 'General';
    if (b.unit !== undefined) p.unit = String(b.unit || '').trim().slice(0, 40);
    if (b.notes !== undefined || b.description !== undefined) p.notes = String(b.notes ?? b.description ?? '').trim().slice(0, 1000);
    if (b.minStock !== undefined) {
      const min = b.minStock === null || String(b.minStock).trim() === '' ? null : num(b.minStock);
      if (min !== null && (Number.isNaN(min) || min < 0)) return fail(res, 400, 'Minimum stock must be a non-negative number.');
      p.minStock = min;
    }
    // The edit form's Status field saves with the rest of the changes.
    if (b.isActive !== undefined || b.status !== undefined) {
      const want = typeof b.isActive === 'boolean' ? b.isActive : String(b.status || '').toLowerCase() === 'active';
      if (typeof b.isActive !== 'boolean' && !['active', 'inactive'].includes(String(b.status || '').toLowerCase())) {
        return fail(res, 400, 'status must be Active or Inactive.');
      }
      p.isActive = want;
    }
    // The currency the prices are kept in. It can only change while the product has no stock history,
    // because every movement already recorded was valued in the old one.
    if (b.currency !== undefined && b.currency !== p.currency) {
      const want = String(b.currency || '').trim();
      if (!['USD', 'Kz'].includes(want)) return fail(res, 400, 'currency must be USD or Kz.');
      const moves = await StockMove.countDocuments({ productId: p._id });
      if (moves > 0) return fail(res, 409, `The currency of ${p.sku} cannot change because it already has stock movements. Create a new product instead.`);
      p.currency = want;
    }

    const src = b.prices || {};
    const map = { cash: src.cash ?? b.price, credit: src.credit, wholesale: src.wholesale };
    for (const k of Object.keys(map)) {
      if (map[k] === undefined) continue;
      const n = num(map[k]);
      if (Number.isNaN(n) || n < 0) return fail(res, 400, `Price (${k}) must be a non-negative number.`);
      p.prices[k] = n;
    }
    await p.save();
    await logAudit({
      entityType: 'Product',
      entityId: p._id,
      entityNumber: p.sku,
      action: 'UPDATE',
      reason: `Product ${p.sku} updated`,
      before,
      after: productSnapshot(p),
      performedBy: req.user?._id || null,
    });
    res.json({ success: true, data: toDto(p.toObject()) });
  } catch (e) {
    if (e.code === 11000) return fail(res, 409, e.keyPattern && e.keyPattern.barcode ? 'Barcode already exists on another product.' : 'SKU already exists.');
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
    await logAudit({
      entityType: 'Product',
      entityId: p._id,
      entityNumber: p.sku,
      action: 'UPDATE',
      reason: `Product ${p.sku} ${isActive ? 'activated' : 'deactivated'}`,
      after: productSnapshot(p),
      performedBy: req.user?._id || null,
    });
    res.json({ success: true, data: toDto(p) });
  } catch (e) { next(e); }
}

// GET /api/products/barcode/:code  (a scan goes straight to the one product carrying the code)
async function byBarcode(req, res, next) {
  try {
    const code = String(req.params.code || '').trim();
    if (!code) return fail(res, 400, 'Barcode is required.');
    await loadLowStock();
    const p = await Product.findOne({ barcode: code }).lean();
    if (!p) return fail(res, 404, 'No product carries this barcode.');
    res.json({ success: true, data: toDto(p) });
  } catch (e) { next(e); }
}

// ---- product image: POST/GET/DELETE /api/products/:id/image, raw body, 5 MB, JPEG/PNG/WEBP
// POST /api/products/:id/image?filename=front.jpg   body: the raw image (Content-Type image/jpeg, image/png or image/webp)
async function imageUpload(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid product id.');
    const buf = Buffer.isBuffer(req.body) ? req.body : null;
    if (!buf || !buf.length) return fail(res, 400, 'Send the image as the request body (image/jpeg, image/png or image/webp).');
    if (buf.length > upload.MAX_BYTES) return fail(res, 413, 'The image is larger than 5 MB.');
    const kind = upload.sniff(buf, IMAGE_TYPES);
    if (!kind) return fail(res, 400, 'Only JPEG, PNG or WEBP images are accepted.');
    const p = await Product.findById(req.params.id);
    if (!p) return fail(res, 404, 'Product not found.');
    const old = p.image && p.image.storedName;
    const storedName = await upload.store(IMAGE_DIR, String(p._id), buf, kind.ext);
    p.image = {
      filename: upload.shownName(req.query.filename, `product${kind.ext}`),
      storedName,
      mimeType: kind.mime,
      size: buf.length,
      uploadedAt: new Date(),
      uploadedBy: req.user?._id || null,
    };
    await p.save();
    await upload.remove(IMAGE_DIR, old);
    await logAudit({
      entityType: 'Product',
      entityId: p._id,
      entityNumber: p.sku,
      action: 'UPDATE',
      reason: `Picture of product ${p.sku} set`,
      after: { picture: p.image.filename },
      performedBy: req.user?._id || null,
    });
    res.status(201).json({ success: true, data: toDto(p.toObject()) });
  } catch (e) { next(e); }
}

// GET /api/products/:id/image  (needs a login, like the rest of the product list)
async function imageDownload(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid product id.');
    const p = await Product.findById(req.params.id).lean();
    if (!p) return fail(res, 404, 'Product not found.');
    if (!p.image || !p.image.storedName) return fail(res, 404, 'This product has no image.');
    if (!upload.send(res, IMAGE_DIR, p.image)) return fail(res, 404, 'The image file is missing on the server.');
  } catch (e) { next(e); }
}

// DELETE /api/products/:id/image
async function imageRemove(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid product id.');
    const p = await Product.findById(req.params.id);
    if (!p) return fail(res, 404, 'Product not found.');
    if (!p.image || !p.image.storedName) return fail(res, 404, 'This product has no image.');
    const old = p.image.storedName;
    p.image = { filename: '', storedName: '', mimeType: '', size: 0, uploadedAt: null, uploadedBy: null };
    await p.save();
    await upload.remove(IMAGE_DIR, old);
    await logAudit({
      entityType: 'Product',
      entityId: p._id,
      entityNumber: p.sku,
      action: 'UPDATE',
      reason: `Picture of product ${p.sku} removed`,
      performedBy: req.user?._id || null,
    });
    res.json({ success: true, data: toDto(p.toObject()) });
  } catch (e) { next(e); }
}

// DELETE /api/products/:id
// The frame's Danger zone: a product that has ever moved stock (a purchase, a sale, a transfer, an opening count)
// keeps its history, so it is refused and the page points at Inactive instead. A product nobody ever touched goes.
async function remove(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid product id.');
    const p = await Product.findById(req.params.id);
    if (!p) return fail(res, 404, 'Product not found.');
    const moves = await StockMove.countDocuments({ productId: p._id });
    const onHand = (p.stock?.available || 0) + (p.stock?.damaged || 0);
    if (moves > 0 || onHand > 0) {
      return fail(res, 409, 'This product has stock history, so it cannot be deleted. Set it to Inactive instead.');
    }
    await logAudit({
      entityType: 'Product', entityId: p._id, entityNumber: p.sku, action: 'DELETE',
      reason: `Product ${p.sku} deleted`, before: productSnapshot(p), performedBy: req.user?._id || null,
    });
    await Product.deleteOne({ _id: p._id });
    res.json({ success: true, data: { id: String(p._id), deleted: true } });
  } catch (e) { next(e); }
}

module.exports = {
  list, stats, categories, stockSummary, getOne, ledger, byBarcode, create, update, setStatus,
  imageUpload, imageDownload, imageRemove, remove,
};
