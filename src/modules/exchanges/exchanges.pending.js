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
const { buildLine, linesOf } = require('./exchanges.lines');

const BUCKETS = ['AVAILABLE', 'DAMAGED'];

function httpError(code, message) {
  const e = new Error(message);
  e.statusCode = code;
  return e;
}


// Loads every product a side names, keyed by id, and fails loudly when one is missing.
async function loadLineProducts(input, session) {
  const ids = input.map((l) => l.productId);
  const rows = await Product.find({ _id: { $in: ids } }).session(session);
  const map = new Map(rows.map((r) => [String(r._id), r]));
  for (const id of ids) if (!map.get(String(id))) throw httpError(404, `Product not found: ${id}`);
  return map;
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
  customerId = null, outgoing, incoming, outgoingLines = null, incomingLines = null,
  exchangeRate = null, settlement = null,
  reason = '', warehouseId = null, performedBy = null, date = new Date(),
}) {
  const settlementPlan = cleanSettlement(settlement, { customerId });
  // A multi-line exchange names its lines; an older caller sends one outgoing and one incoming side.
  const outInput = Array.isArray(outgoingLines) && outgoingLines.length ? outgoingLines : outgoing ? [outgoing] : [];
  const inInput = Array.isArray(incomingLines) && incomingLines.length ? incomingLines : incoming ? [incoming] : [];
  if (!outInput.length || !inInput.length) throw httpError(400, 'An exchange needs at least one given line and one taken-back line.');
  for (const l of [...outInput, ...inInput]) {
    if (!l || !l.productId) throw httpError(400, 'Every exchange line needs a product.');
    if (toDecimal(l.quantity).lte(0)) throw httpError(400, 'Every exchange line needs a quantity greater than zero.');
    bucketOf(l.stockBucket);
  }

  return runInTransaction(async (session) => {
    const wh = await resolveWarehouse(warehouseId, session);
    let customer = null;
    if (customerId) {
      customer = await Customer.findById(customerId).session(session);
      if (!customer) throw httpError(404, 'Customer not found.');
      if (customer.isActive === false) throw httpError(400, `Customer "${customer.name}" is inactive.`);
    }
    const outP = await loadLineProducts(outInput, session);
    const inP = await loadLineProducts(inInput, session);
    const outCurrencies = new Set(outInput.map((l) => outP.get(String(l.productId)).currency));
    const inCurrencies = new Set(inInput.map((l) => inP.get(String(l.productId)).currency));
    if (outCurrencies.size > 1 || inCurrencies.size > 1) {
      throw httpError(400, 'Every line on one side of an exchange must use the same currency.');
    }
    if ([...outCurrencies][0] !== [...inCurrencies][0] && !(Number(exchangeRate) > 0)) {
      throw httpError(400, 'An exchange rate is required when the two sides use different currencies.');
    }
    const given = outInput.map((l) => buildLine(outP.get(String(l.productId)), { quantity: l.quantity, stockBucket: l.stockBucket, unitPrice: l.unitPrice }));
    const taken = inInput.map((l) => buildLine(inP.get(String(l.productId)), { quantity: l.quantity, stockBucket: l.stockBucket, unitPrice: l.unitPrice }));

    const number = await getNextSequence('PRODUCT_EXCHANGE', 'EX', session);
    const [doc] = await ProductExchange.create([{
      number,
      status: 'PENDING',
      warehouseId: wh.id,
      customerId: customer ? customer._id : null,
      customerNameSnapshot: customer ? customer.name : '',
      // The lines are the document. The first line also fills the single-side fields, so anything that still
      // reads an exchange the old way keeps working.
      outgoingLines: given,
      incomingLines: taken,
      outgoing: given[0],
      incoming: taken[0],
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

    const { given, taken } = linesOf(doc);
    const note = doc.reason || `Product exchange ${doc.number}`;

    // Each line moves its own product, and each side keeps its own price. Nothing is revalued to match the
    // other side: the unit cost is the product's cost today, the line total stays at its unit price.
    const moveGiven = [];
    for (const line of given) {
      const p = await Product.findById(line.productId).session(session);
      if (!p) throw httpError(404, 'A given product is no longer there.');
      const unitCost = toDecimal(p.cost).toDecimalPlaces(4).toNumber();
      await deductStock({
        productId: p._id, quantity: line.quantity, unitCost, currency: p.currency,
        stockBucket: bucketOf(line.stockBucket), referenceType: 'ADJUSTMENT', referenceNumber: doc.number,
        reason: `${note} (out)`, warehouseId: doc.warehouseId || null, performedBy, date,
      }, session);
      moveGiven.push({
        productId: line.productId, skuSnapshot: line.skuSnapshot || p.sku, nameSnapshot: line.nameSnapshot || p.name,
        stockBucket: bucketOf(line.stockBucket), quantity: line.quantity, unitCost,
        unitPrice: line.unitPrice === null || line.unitPrice === undefined ? null : line.unitPrice,
        currency: p.currency,
        totalValue: mulMoney(line.quantity, line.unitPrice === null || line.unitPrice === undefined ? unitCost : line.unitPrice, 2),
      });
    }
    const moveTaken = [];
    for (const line of taken) {
      const p = await Product.findById(line.productId).session(session);
      if (!p) throw httpError(404, 'A taken-back product is no longer there.');
      const unitCost = toDecimal(p.cost).toDecimalPlaces(4).toNumber();
      await receiveStock({
        productId: p._id, quantity: line.quantity, unitCost, currency: p.currency,
        stockBucket: bucketOf(line.stockBucket), referenceType: 'ADJUSTMENT', referenceNumber: doc.number,
        reason: `${note} (in)`, warehouseId: doc.warehouseId || null, performedBy, date,
      }, session);
      moveTaken.push({
        productId: line.productId, skuSnapshot: line.skuSnapshot || p.sku, nameSnapshot: line.nameSnapshot || p.name,
        stockBucket: bucketOf(line.stockBucket), quantity: line.quantity, unitCost,
        unitPrice: line.unitPrice === null || line.unitPrice === undefined ? null : line.unitPrice,
        currency: p.currency,
        totalValue: mulMoney(line.quantity, line.unitPrice === null || line.unitPrice === undefined ? unitCost : line.unitPrice, 2),
      });
    }

    doc.outgoingLines = moveGiven;
    doc.incomingLines = moveTaken;
    doc.outgoing = moveGiven[0] || doc.outgoing;
    doc.incoming = moveTaken[0] || doc.incoming;
    doc.status = 'POSTED';
    doc.completedAt = date;
    await doc.save({ session });
    await applySettlement(doc, session, { performedBy, date });

    await logAudit({
      entityType: 'ProductExchange', entityId: doc._id, entityNumber: doc.number,
      action: 'POST', reason: note,
      before: { status: 'PENDING' }, after: { status: 'POSTED', given: moveGiven.length, taken: moveTaken.length },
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
