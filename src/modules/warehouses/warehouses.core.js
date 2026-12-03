// Small helpers the stock service uses. No HTTP here.
const mongoose = require('mongoose');
const Warehouse = require('./warehouse');
const WarehouseStock = require('./warehouseStock');
const { addMoney, subMoney, toDecimal } = require('../../shared/utils/money');
const { getNextSequence } = require('../../shared/services/sequence.service');

const httpErr = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const field = (bucket) => (bucket === 'DAMAGED' ? 'damaged' : 'available');

// The default warehouse, created on first need.
async function ensureDefault(session = null) {
  let d = await Warehouse.findOne({ isDefault: true }).session(session);
  if (d) return d;
  const code = await getNextSequence('WAREHOUSE', 'WH', session);
  try {
    [d] = await Warehouse.create([{ code, name: 'Main Warehouse', location: '', isDefault: true }], { session });
  } catch (e) {
    if (e && e.code === 11000) {
      // another request made it first (or a warehouse already uses the name)
      d = await Warehouse.findOne({ isDefault: true }).session(session);
      if (d) return d;
      d = await Warehouse.findOneAndUpdate({ name: 'Main Warehouse' }, { $set: { isDefault: true } }, { new: true, session });
      if (d) return d;
    }
    throw e;
  }
  return d;
}

/**
 * Turns a warehouseId from a request into { id, isDefault, doc }.
 * null / undefined / the default warehouse -> isDefault (id null: movements of the default warehouse store no warehouse id).
 * An unknown or switched-off warehouse is refused.
 */
async function resolveWarehouse(warehouseId, session = null, { allowInactive = false } = {}) {
  if (warehouseId === null || warehouseId === undefined || warehouseId === '') return { id: null, isDefault: true, doc: null };
  if (!mongoose.Types.ObjectId.isValid(warehouseId)) throw httpErr(400, 'Invalid warehouseId.');
  const w = await Warehouse.findById(warehouseId).session(session);
  if (!w) throw httpErr(404, 'Warehouse not found.');
  if (!w.isActive && !allowInactive) throw httpErr(400, `Warehouse "${w.name}" is switched off.`);
  if (w.isDefault) return { id: null, isDefault: true, doc: w };
  return { id: w._id, isDefault: false, doc: w };
}

// Total held in non-default warehouses for one product and bucket.
async function othersTotal(productId, bucket, session = null) {
  const f = field(bucket);
  const agg = await WarehouseStock.aggregate([
    { $match: { productId: new mongoose.Types.ObjectId(String(productId)) } },
    { $group: { _id: null, total: { $sum: `$${f}` } } },
  ]).session(session);
  return toDecimal(agg.length ? agg[0].total : 0);
}

// What the default warehouse holds: product total minus everything in other warehouses.
async function defaultQty(product, bucket, session = null) {
  const total = toDecimal(product.stock[field(bucket)] || 0);
  return total.minus(await othersTotal(product._id, bucket, session));
}

// Quantity of a product in a resolved warehouse.
async function qtyIn(product, wh, bucket, session = null) {
  if (wh.isDefault) return defaultQty(product, bucket, session);
  const row = await WarehouseStock.findOne({ warehouseId: wh.id, productId: product._id }).session(session);
  return toDecimal(row ? row[field(bucket)] : 0);
}

// Applies the warehouse side of a receive (+) or deduct (-). Product totals are changed by the caller.
// Default warehouse: only checked on a deduct (it cannot take stock that belongs to other warehouses).
async function applyToWarehouse(product, wh, bucket, delta, session = null) {
  const f = field(bucket);
  const d = toDecimal(delta);
  if (wh.isDefault) {
    if (d.lt(0) && (await defaultQty(product, bucket, session)).lt(d.abs())) {
      throw httpErr(400, `Insufficient ${bucket.toLowerCase()} stock for ${product.sku} in the main warehouse (other warehouses hold the rest).`);
    }
    return;
  }
  let row = await WarehouseStock.findOne({ warehouseId: wh.id, productId: product._id }).session(session);
  if (!row) {
    if (d.lt(0)) throw httpErr(400, `Insufficient ${bucket.toLowerCase()} stock for ${product.sku} in warehouse "${wh.doc.name}": available 0, requested ${d.abs().toString()}.`);
    [row] = await WarehouseStock.create([{ warehouseId: wh.id, productId: product._id, available: 0, damaged: 0 }], { session });
  }
  const cur = toDecimal(row[f] || 0);
  if (d.lt(0) && cur.lt(d.abs())) {
    throw httpErr(400, `Insufficient ${bucket.toLowerCase()} stock for ${product.sku} in warehouse "${wh.doc.name}": available ${cur.toString()}, requested ${d.abs().toString()}.`);
  }
  row[f] = d.gte(0) ? addMoney(cur.toNumber(), d.toNumber(), 6) : subMoney(cur.toNumber(), d.abs().toNumber(), 6);
  await row.save({ session });
}

// Per-user warehouse blocking. SUPER_ADMIN is never blocked. The decision uses the stored user, never the request body.
const blockedIds = (user) => (user && user.role !== 'SUPER_ADMIN' ? (user.blockedWarehouseIds || []).map(String) : []);
const canUseWarehouse = (user, id) => !blockedIds(user).includes(String(id));
function assertWarehouseAccess(user, id) {
  if (!canUseWarehouse(user, id)) throw httpErr(403, 'You do not have access to this warehouse.');
}
// null / undefined means the main warehouse: check against its real id.
async function assertWarehouseAccessOrDefault(user, id, session = null) {
  const real = id ? id : (await ensureDefault(session))._id;
  assertWarehouseAccess(user, real);
  return real;
}

module.exports = { blockedIds, canUseWarehouse, assertWarehouseAccess, assertWarehouseAccessOrDefault, ensureDefault, resolveWarehouse, applyToWarehouse, defaultQty, othersTotal, qtyIn, httpErr, field };
