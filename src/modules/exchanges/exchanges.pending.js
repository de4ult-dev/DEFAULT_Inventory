const ProductExchange = require('./productExchange');
const Customer = require('../customers/customer');
const Product = require('../inventory/product');
const { receiveStock, deductStock } = require('../inventory/inventory.service');
const { convertWithManualRate } = require('../collections/collections.service');
const { runInTransaction } = require('../../shared/utils/transaction');
const { mulMoney, toDecimal } = require('../../shared/utils/money');
const { getNextSequence } = require('../../shared/services/sequence.service');
const { logAudit } = require('../../shared/services/audit.service');
const { cleanSettlement, applySettlement } = require('./exchanges.settlement');
const { resolveWarehouse } = require('../warehouses/warehouses.core');

const BUCKETS = ['AVAILABLE', 'DAMAGED'];

function httpError(code, message) {
  const e = new Error(message);
  e.statusCode = code;
  return e;
}

function bucketOf(v) {
  const b = v ? String(v).trim().toUpperCase() : 'AVAILABLE';
  if (!BUCKETS.includes(b)) throw httpError(400, `Invalid stock bucket: ${v}`);
  return b;
}

function side(product, qty, bucket, unitCost) {
  const q = toDecimal(qty).toDecimalPlaces(6).toNumber();
  const c = toDecimal(unitCost).toDecimalPlaces(4).toNumber();
  return {
    productId: product._id,
    skuSnapshot: product.sku,
    nameSnapshot: product.name,
    stockBucket: bucket,
    quantity: q,
    unitCost: c,
    currency: product.currency,
    totalValue: mulMoney(q, c, 2),
  };
}

/**
 * Create an exchange as PENDING: validates everything, takes a number (EX-...),
 * but does NOT touch stock. Costs shown here are a snapshot and get recalculated on completion.
 */
async function createPendingExchange({
  customerId = null, outgoing, incoming, exchangeRate = null, settlement = null,
  reason = '', warehouseId = null, performedBy = null, date = new Date(),
}) {
  const settlementPlan = cleanSettlement(settlement, { customerId });
  if (!outgoing?.productId || !incoming?.productId) throw httpError(400, 'Both outgoing and incoming products are required.');
  if (toDecimal(outgoing.quantity).lte(0) || toDecimal(incoming.quantity).lte(0)) {
    throw httpError(400, 'Outgoing and incoming quantities must be greater than zero.');
  }
  const outBucket = bucketOf(outgoing.stockBucket);
  const inBucket = bucketOf(incoming.stockBucket);

  return runInTransaction(async (session) => {
    const wh = await resolveWarehouse(warehouseId, session);
    let customer = null;
    if (customerId) {
      customer = await Customer.findById(customerId).session(session);
      if (!customer) throw httpError(404, 'Customer not found.');
      if (customer.isActive === false) throw httpError(400, `Customer "${customer.name}" is inactive.`);
    }
    const outP = await Product.findById(outgoing.productId).session(session);
    const inP = await Product.findById(incoming.productId).session(session);
    if (!outP || !inP) throw httpError(404, 'Outgoing or incoming product not found.');
    if (outP.currency !== inP.currency && !(Number(exchangeRate) > 0)) {
      throw httpError(400, 'An exchange rate is required when the two products use different currencies.');
    }

    const number = await getNextSequence('PRODUCT_EXCHANGE', 'EX', session);
    const [doc] = await ProductExchange.create([{
      number,
      status: 'PENDING',
      warehouseId: wh.id,
      customerId: customer ? customer._id : null,
      customerNameSnapshot: customer ? customer.name : '',
      outgoing: side(outP, outgoing.quantity, outBucket, outP.cost || 0),
      incoming: side(inP, incoming.quantity, inBucket, inP.cost || 0),
      exchangeRate: exchangeRate ? toDecimal(exchangeRate).toDecimalPlaces(6).toNumber() : 1,
      settlement: settlementPlan,
      reason,
      date,
      createdBy: performedBy,
    }], { session });

    await logAudit({
      entityType: 'ProductExchange', entityId: doc._id, entityNumber: doc.number,
      action: 'CREATE', reason: reason || `Pending product exchange ${doc.number}`,
      before: null, after: { number: doc.number, status: 'PENDING' },
      performedBy, timestamp: date,
    }, session);

    return { exchange: doc };
  });
}

/**
 * PENDING -> POSTED. Moves stock now (deduct outgoing, receive incoming),
 * same rules as an immediate exchange.
 */
async function completePendingExchange({ exchangeId, performedBy = null, date = new Date() }) {
  return runInTransaction(async (session) => {
    const doc = await ProductExchange.findById(exchangeId).session(session);
    if (!doc) throw httpError(404, 'Product exchange not found.');
    if (doc.status !== 'PENDING') throw httpError(400, `Only PENDING exchanges can be completed (current: ${doc.status}).`);

    const outP = await Product.findById(doc.outgoing.productId).session(session);
    const inP = await Product.findById(doc.incoming.productId).session(session);
    if (!outP || !inP) throw httpError(404, 'Outgoing or incoming product not found.');

    const outBucket = bucketOf(doc.outgoing.stockBucket);
    const inBucket = bucketOf(doc.incoming.stockBucket);
    const outQty = doc.outgoing.quantity;
    const inQty = doc.incoming.quantity;

    const outUnitCost = toDecimal(outP.cost).toDecimalPlaces(4).toNumber();
    const outTotal = mulMoney(outQty, outUnitCost, 2);

    let inUnitCost;
    let rateUsed = doc.exchangeRate || 1;
    if (outP.currency === inP.currency) {
      inUnitCost = toDecimal(outTotal).div(inQty).toDecimalPlaces(4).toNumber();
    } else {
      const conv = convertWithManualRate(outTotal, outP.currency, inP.currency, doc.exchangeRate, 4);
      rateUsed = conv.rateUsed;
      inUnitCost = toDecimal(conv.convertedAmount).div(inQty).toDecimalPlaces(4).toNumber();
    }
    const note = doc.reason || `Product exchange ${doc.number}`;

    await deductStock({
      productId: outP._id, quantity: outQty, unitCost: outUnitCost, currency: outP.currency,
      stockBucket: outBucket, referenceType: 'ADJUSTMENT', referenceNumber: doc.number,
      reason: `${note} (out)`, warehouseId: doc.warehouseId || null, performedBy, date,
    }, session);

    await receiveStock({
      productId: inP._id, quantity: inQty, unitCost: inUnitCost, currency: inP.currency,
      stockBucket: inBucket, referenceType: 'ADJUSTMENT', referenceNumber: doc.number,
      reason: `${note} (in)`, warehouseId: doc.warehouseId || null, performedBy, date,
    }, session);

    doc.outgoing = side(outP, outQty, outBucket, outUnitCost);
    doc.incoming = side(inP, inQty, inBucket, inUnitCost);
    doc.exchangeRate = rateUsed;
    doc.status = 'POSTED';
    doc.completedAt = date;
    await doc.save({ session });
    await applySettlement(doc, session, { performedBy, date });

    await logAudit({
      entityType: 'ProductExchange', entityId: doc._id, entityNumber: doc.number,
      action: 'POST', reason: note,
      before: { status: 'PENDING' }, after: { status: 'POSTED' },
      performedBy, timestamp: date,
    }, session);

    return { exchange: doc };
  });
}

/** Cancel a PENDING exchange: no stock was moved, so nothing to restore. */
async function cancelPendingExchange({ exchangeId, reason = '', performedBy = null, date = new Date() }) {
  return runInTransaction(async (session) => {
    const doc = await ProductExchange.findById(exchangeId).session(session);
    if (!doc) throw httpError(404, 'Product exchange not found.');
    if (doc.status !== 'PENDING') throw httpError(400, `Exchange is not pending (current: ${doc.status}).`);
    doc.status = 'CANCELLED';
    doc.cancelledAt = date;
    doc.cancelReason = reason;
    await doc.save({ session });
    await logAudit({
      entityType: 'ProductExchange', entityId: doc._id, entityNumber: doc.number,
      action: 'CANCEL', reason: reason || `Cancelled pending exchange ${doc.number}`,
      before: { status: 'PENDING' }, after: { status: 'CANCELLED' },
      performedBy, timestamp: date,
    }, session);
    return { exchange: doc };
  });
}

module.exports = { createPendingExchange, completePendingExchange, cancelPendingExchange };
