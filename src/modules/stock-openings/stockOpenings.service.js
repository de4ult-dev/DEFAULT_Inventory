const mongoose = require('mongoose');
const StockOpening = require('./stockOpening');
const { STOCK_OPENING_PREFIX } = require('./stockOpening');
const Product = require('../inventory/product');
const { receiveStock, deductStock } = require('../inventory/inventory.service');
const { resolveWarehouse } = require('../warehouses/warehouses.core');
const { runInTransaction } = require('../../shared/utils/transaction');
const { toDecimal } = require('../../shared/utils/money');
const { getNextSequence } = require('../../shared/services/sequence.service');
const { logAudit } = require('../../shared/services/audit.service');

const httpErr = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);

// Checks the request body and returns the fields to store. Used for a draft and for posting at once.
async function cleanOpening(b) {
  if (b.warehouseId && !validId(b.warehouseId)) throw httpErr(400, 'Invalid warehouseId.');
  const wh = await resolveWarehouse(b.warehouseId || null);
  if (!Array.isArray(b.items) || b.items.length === 0) throw httpErr(400, 'An opening stock document needs at least one item.');
  const seen = new Set();
  const items = [];
  for (const it of b.items) {
    if (!it || !validId(it.productId)) throw httpErr(400, 'Each item needs a valid productId.');
    if (seen.has(String(it.productId))) throw httpErr(400, 'Each product can appear once. Add the quantities together.');
    seen.add(String(it.productId));
    const q = toDecimal(it.quantity);
    if (!q.gt(0)) throw httpErr(400, 'Each item needs a quantity greater than zero.');
    if (it.unitCost === undefined || it.unitCost === null || it.unitCost === '' || toDecimal(it.unitCost).lt(0)) {
      throw httpErr(400, 'Each item needs a unitCost of zero or more.');
    }
    const p = await Product.findById(it.productId).lean();
    if (!p) throw httpErr(404, `Product not found: ${it.productId}`);
    items.push({
      productId: p._id, skuSnapshot: p.sku, nameSnapshot: p.name,
      quantity: q.toDecimalPlaces(6).toNumber(), unitCost: toDecimal(it.unitCost).toDecimalPlaces(4).toNumber(), currency: p.currency,
    });
  }
  let date = null;
  if (b.date !== undefined && b.date !== null && b.date !== '') {
    if (isNaN(new Date(b.date))) throw httpErr(400, 'Invalid date.');
    date = new Date(b.date);
  }
  return { warehouseId: wh.id, items, date, notes: String(b.notes || ''), reference: String(b.reference || '').trim().slice(0, 60) };
}

// Takes the number and puts the goods into the warehouse. Everything in one transaction.
async function postOpening(doc, { performedBy = null, date = null } = {}, session) {
  const when = date || doc.date || new Date();
  const wh = await resolveWarehouse(doc.warehouseId || null, session);
  const number = await getNextSequence('STOCK_OPENING', STOCK_OPENING_PREFIX, session);
  for (const it of doc.items) {
    await receiveStock({
      productId: it.productId, quantity: it.quantity, unitCost: it.unitCost, currency: it.currency,
      stockBucket: 'AVAILABLE', referenceType: 'OPENING', referenceNumber: number,
      reason: doc.notes || `Opening stock ${number}`, warehouseId: wh.id, performedBy, date: when,
    }, session);
  }
  doc.number = number;
  doc.status = 'POSTED';
  doc.postedAt = new Date();
  doc.date = when;
  await doc.save({ session });
  await logAudit({
    entityType: 'StockOpening', entityId: doc._id, entityNumber: number, action: 'POST',
    reason: doc.notes || `Opening stock ${number}`, before: { status: 'DRAFT' },
    after: { status: 'POSTED', items: doc.items.length, warehouseId: doc.warehouseId || null },
    performedBy, timestamp: when,
  }, session);
  return doc;
}

async function createOpening(body, { performedBy = null, post = true } = {}) {
  const fields = await cleanOpening(body);
  if (!post) return StockOpening.create({ ...fields, status: 'DRAFT', createdBy: performedBy, updatedBy: performedBy });
  return runInTransaction(async (session) => {
    const [doc] = await StockOpening.create([{ ...fields, status: 'DRAFT', createdBy: performedBy, updatedBy: performedBy }], { session });
    return postOpening(doc, { performedBy }, session);
  });
}

async function updateOpening(id, body, { performedBy = null } = {}) {
  const doc = await StockOpening.findById(id);
  if (!doc) throw httpErr(404, 'Opening stock document not found.');
  if (doc.status !== 'DRAFT') throw httpErr(409, `This document is ${doc.status.toLowerCase()} and can no longer be edited.`);
  doc.set(await cleanOpening(body));
  doc.updatedBy = performedBy;
  await doc.save();
  return doc;
}

async function postDraft(id, { performedBy = null, date = null } = {}) {
  return runInTransaction(async (session) => {
    const doc = await StockOpening.findById(id).session(session);
    if (!doc) throw httpErr(404, 'Opening stock document not found.');
    if (doc.status !== 'DRAFT') throw httpErr(409, 'Only a draft can be posted.');
    return postOpening(doc, { performedBy, date }, session);
  });
}

async function discardDraft(id, { performedBy = null } = {}) {
  const doc = await StockOpening.findOneAndUpdate(
    { _id: id, status: 'DRAFT' },
    { $set: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: 'Draft discarded', updatedBy: performedBy } },
    { new: true }
  );
  if (!doc) {
    const exists = await StockOpening.exists({ _id: id });
    throw httpErr(exists ? 409 : 404, exists ? 'Only a draft can be discarded.' : 'Opening stock document not found.');
  }
  return doc;
}

// Takes the goods out again. Refused when they were already sold or moved (not enough left in the warehouse).
async function cancelOpening(id, { reason = '', performedBy = null, date = new Date() } = {}) {
  return runInTransaction(async (session) => {
    const doc = await StockOpening.findById(id).session(session);
    if (!doc) throw httpErr(404, 'Opening stock document not found.');
    if (doc.status !== 'POSTED') throw httpErr(400, `Only a posted document can be cancelled (current: ${doc.status}).`);
    const note = String(reason || '').trim() || `Cancelled opening stock ${doc.number}`;
    for (const it of doc.items) {
      try {
        await deductStock({
          productId: it.productId, quantity: it.quantity, unitCost: it.unitCost, currency: it.currency,
          stockBucket: 'AVAILABLE', referenceType: 'OPENING', referenceNumber: doc.number,
          reason: note, allowInactiveProduct: true, allowInactiveWarehouse: true,
          warehouseId: doc.warehouseId || null, performedBy, date,
        }, session);
      } catch (e) {
        if (e && e.statusCode && e.statusCode < 500) throw httpErr(400, `Opening stock ${doc.number} cannot be cancelled: ${e.message}`);
        throw e;
      }
    }
    doc.status = 'CANCELLED';
    doc.cancelReason = note;
    doc.cancelledAt = date;
    doc.updatedBy = performedBy;
    await doc.save({ session });
    await logAudit({
      entityType: 'StockOpening', entityId: doc._id, entityNumber: doc.number, action: 'CANCEL',
      reason: note, before: { status: 'POSTED' }, after: { status: 'CANCELLED' }, performedBy, timestamp: date,
    }, session);
    return doc;
  });
}

module.exports = { createOpening, updateOpening, postDraft, discardDraft, cancelOpening, httpErr };
