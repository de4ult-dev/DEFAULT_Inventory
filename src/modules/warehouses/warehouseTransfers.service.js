const WarehouseTransfer = require('./warehouseTransfer');
const Warehouse = require('./warehouse');
const Product = require('../inventory/product');
const { receiveStock, deductStock } = require('../inventory/inventory.service');
const { resolveWarehouse, ensureDefault, httpErr } = require('./warehouses.core');
const { runInTransaction } = require('../../shared/utils/transaction');
const { toDecimal } = require('../../shared/utils/money');
const { getNextSequence } = require('../../shared/services/sequence.service');
const { logAudit } = require('../../shared/services/audit.service');

const BUCKETS = ['AVAILABLE', 'DAMAGED'];
const q6 = (v) => toDecimal(v).toDecimalPlaces(6).toNumber();

async function createTransfer({ fromWarehouseId, toWarehouseId, items, notes = '', driver = '', performedBy = null, date = new Date() }) {
  if (!Array.isArray(items) || items.length === 0) throw httpErr(400, 'A transfer needs at least one item.');
  await ensureDefault();
  return runInTransaction(async (session) => {
    const from = await resolveWarehouse(fromWarehouseId, session);
    const to = await resolveWarehouse(toWarehouseId, session);
    const fromId = from.doc ? from.doc._id : (await ensureDefault(session))._id;
    const toId = to.doc ? to.doc._id : (await ensureDefault(session))._id;
    if (String(fromId) === String(toId)) throw httpErr(400, 'The two warehouses must be different.');
    const seen = new Set();
    const lines = [];
    for (const it of items) {
      if (!it || !it.productId) throw httpErr(400, 'Each item needs a productId.');
      const bucket = String(it.stockBucket || 'AVAILABLE').toUpperCase();
      if (!BUCKETS.includes(bucket)) throw httpErr(400, `Invalid stock bucket: ${it.stockBucket}`);
      const qty = toDecimal(it.quantity);
      if (!qty.gt(0)) throw httpErr(400, 'Each item needs a quantity greater than zero.');
      const key = `${it.productId}:${bucket}`;
      if (seen.has(key)) throw httpErr(400, 'The same product appears twice in the transfer.');
      seen.add(key);
      const p = await Product.findById(it.productId).session(session);
      if (!p) throw httpErr(404, `Product not found: ${it.productId}`);
      lines.push({ product: p, bucket, qty: q6(qty) });
    }
    const number = await getNextSequence('WAREHOUSE_TRANSFER', 'TRS', session);
    const docItems = [];
    for (const l of lines) {
      const unitCost = l.product.cost || 0;
      await deductStock({
        productId: l.product._id, quantity: l.qty, unitCost, currency: l.product.currency, stockBucket: l.bucket,
        warehouseId: from.id, referenceType: 'WAREHOUSE_TRANSFER', referenceNumber: number,
        reason: `Transfer ${number} out`, performedBy, date,
      }, session);
      docItems.push({
        productId: l.product._id, skuSnapshot: l.product.sku, nameSnapshot: l.product.name, stockBucket: l.bucket,
        quantity: l.qty, unitCost, currency: l.product.currency,
      });
    }
    const [doc] = await WarehouseTransfer.create([{
      number, status: 'IN_TRANSIT', fromWarehouseId: fromId, toWarehouseId: toId, items: docItems, notes, driver: String(driver || '').trim(), date, createdBy: performedBy,
    }], { session });
    await logAudit({
      entityType: 'WarehouseTransfer', entityId: doc._id, entityNumber: number, action: 'CREATE',
      reason: notes || `Transfer ${number}`, after: { from: String(fromId), to: String(toId), items: docItems.length },
      performedBy, timestamp: date,
    }, session);
    return { transfer: doc };
  });
}

/**
 * Receive: items = [{ productId, stockBucket?, receivedQuantity }]. Lines not listed count as received in full.
 * Received goes into the receiving warehouse. A shortfall becomes a difference, UNDER_REVIEW (in no warehouse).
 * More than was sent is refused.
 */
async function receiveTransfer({ transferId, items = null, notes = '', performedBy = null, date = new Date() }) {
  return runInTransaction(async (session) => {
    const doc = await WarehouseTransfer.findById(transferId).session(session);
    if (!doc) throw httpErr(404, 'Transfer not found.');
    if (doc.status !== 'IN_TRANSIT') throw httpErr(409, `Transfer ${doc.number} is ${doc.status.toLowerCase().replace(/_/g, ' ')}; only a transfer in transit can be received.`);
    const given = {};
    for (const r of Array.isArray(items) ? items : []) {
      if (!r || !r.productId) throw httpErr(400, 'Each received line needs a productId.');
      const b = String(r.stockBucket || 'AVAILABLE').toUpperCase();
      const rq = toDecimal(r.receivedQuantity);
      if (rq.isNaN() || rq.lt(0)) throw httpErr(400, 'receivedQuantity cannot be negative.');
      given[`${r.productId}:${b}`] = { quantity: rq, reason: String(r.reason || '').trim() };
    }
    for (const k of Object.keys(given)) {
      if (!doc.items.some((i) => `${i.productId}:${i.stockBucket}` === k)) throw httpErr(400, 'A received line does not match any line of the transfer.');
    }
    const toWh = await Warehouse.findById(doc.toWarehouseId).session(session);
    const diffs = [];
    for (const it of doc.items) {
      const k = `${it.productId}:${it.stockBucket}`;
      const rq = given[k] !== undefined ? given[k].quantity : toDecimal(it.quantity);
      if (rq.gt(it.quantity)) throw httpErr(400, `Received quantity for ${it.skuSnapshot} (${rq.toString()}) is more than was sent (${it.quantity}).`);
      it.receivedQuantity = q6(rq);
      if (rq.gt(0)) {
        await receiveStock({
          productId: it.productId, quantity: it.receivedQuantity, unitCost: it.unitCost, currency: it.currency, stockBucket: it.stockBucket,
          warehouseId: toWh.isDefault ? null : toWh._id, referenceType: 'WAREHOUSE_TRANSFER', referenceNumber: doc.number,
          reason: `Transfer ${doc.number} in`, allowInactiveProduct: true, performedBy, date,
        }, session);
      }
      const miss = toDecimal(it.quantity).minus(rq);
      if (miss.gt(0)) {
        diffs.push({
          productId: it.productId, stockBucket: it.stockBucket, quantity: q6(miss), status: 'UNDER_REVIEW',
          reason: given[k] !== undefined ? given[k].reason : '',
        });
      }
    }
    doc.differences = diffs;
    doc.status = diffs.length ? 'RECEIVED_WITH_DIFFERENCES' : 'RECEIVED';
    doc.receivedAt = date;
    doc.receivedBy = performedBy;
    doc.receiveNotes = notes;
    doc.markModified('items');
    await doc.save({ session });
    await logAudit({
      entityType: 'WarehouseTransfer', entityId: doc._id, entityNumber: doc.number, action: 'RECEIVE',
      reason: notes || `Received ${doc.number}`, before: { status: 'IN_TRANSIT' },
      after: { status: doc.status, differences: diffs.map((d) => ({ productId: String(d.productId), quantity: d.quantity })) },
      performedBy, timestamp: date,
    }, session);
    return { transfer: doc };
  });
}

/**
 * A manager decides what happened to a missing quantity.
 *  WRITE_OFF: confirmed lost; the stock stays gone.
 *  FOUND: it turned up; it goes into the receiving warehouse.
 * Who may do this is decided by the route (SUPER_ADMIN, MANAGER), never by anything in the body.
 */
async function resolveDifference({ transferId, productId, stockBucket = 'AVAILABLE', resolution, notes = '', performedBy = null, date = new Date() }) {
  const res = String(resolution || '').toUpperCase();
  if (!['WRITE_OFF', 'FOUND'].includes(res)) throw httpErr(400, 'resolution must be WRITE_OFF or FOUND.');
  const bucket = String(stockBucket || 'AVAILABLE').toUpperCase();
  return runInTransaction(async (session) => {
    const doc = await WarehouseTransfer.findById(transferId).session(session);
    if (!doc) throw httpErr(404, 'Transfer not found.');
    const d = doc.differences.find((x) => String(x.productId) === String(productId) && x.stockBucket === bucket);
    if (!d) throw httpErr(404, 'No difference for this product on the transfer.');
    if (d.status !== 'UNDER_REVIEW') throw httpErr(409, 'This difference was already decided.');
    const item = doc.items.find((i) => String(i.productId) === String(productId) && i.stockBucket === bucket);
    if (res === 'FOUND') {
      const toWh = await Warehouse.findById(doc.toWarehouseId).session(session);
      await receiveStock({
        productId, quantity: d.quantity, unitCost: item.unitCost, currency: item.currency, stockBucket: bucket,
        warehouseId: toWh.isDefault ? null : toWh._id, referenceType: 'WAREHOUSE_TRANSFER', referenceNumber: doc.number,
        reason: `Transfer ${doc.number} difference found`, allowInactiveProduct: true, performedBy, date,
      }, session);
    }
    d.status = res === 'FOUND' ? 'FOUND' : 'WRITTEN_OFF';
    d.resolvedBy = performedBy;
    d.resolvedAt = date;
    d.resolutionNotes = notes;
    if (doc.differences.every((x) => x.status !== 'UNDER_REVIEW')) doc.status = 'RECEIVED';
    doc.markModified('differences');
    await doc.save({ session });
    await logAudit({
      entityType: 'WarehouseTransfer', entityId: doc._id, entityNumber: doc.number, action: res === 'FOUND' ? 'RECEIVE' : 'OVERRIDE',
      reason: notes || `${res} ${d.quantity} ${item.skuSnapshot}`,
      before: { difference: 'UNDER_REVIEW' }, after: { difference: d.status, quantity: d.quantity, productId: String(productId) },
      performedBy, timestamp: date,
    }, session);
    return { transfer: doc };
  });
}

// Only while in transit: the goods go back to the sending warehouse.
async function cancelTransfer({ transferId, reason = '', performedBy = null, date = new Date() }) {
  return runInTransaction(async (session) => {
    const doc = await WarehouseTransfer.findById(transferId).session(session);
    if (!doc) throw httpErr(404, 'Transfer not found.');
    if (doc.status !== 'IN_TRANSIT') throw httpErr(409, `Transfer ${doc.number} is ${doc.status.toLowerCase().replace(/_/g, ' ')}; only a transfer in transit can be cancelled.`);
    const fromWh = await Warehouse.findById(doc.fromWarehouseId).session(session);
    const why = reason || `Cancelled transfer ${doc.number}`;
    for (const it of doc.items) {
      await receiveStock({
        productId: it.productId, quantity: it.quantity, unitCost: it.unitCost, currency: it.currency, stockBucket: it.stockBucket,
        warehouseId: fromWh.isDefault ? null : fromWh._id, referenceType: 'WAREHOUSE_TRANSFER', referenceNumber: doc.number,
        reason: why, allowInactiveProduct: true, performedBy, date,
      }, session);
    }
    doc.status = 'CANCELLED';
    doc.cancelledAt = date;
    doc.cancelReason = why;
    await doc.save({ session });
    await logAudit({
      entityType: 'WarehouseTransfer', entityId: doc._id, entityNumber: doc.number, action: 'CANCEL', reason: why,
      before: { status: 'IN_TRANSIT' }, after: { status: 'CANCELLED' }, performedBy, timestamp: date,
    }, session);
    return { transfer: doc };
  });
}

module.exports = { createTransfer, receiveTransfer, resolveDifference, cancelTransfer };
