const Proforma = require('./proforma');
const Customer = require('../customers/customer');
const Product = require('../inventory/product');
const { createInvoice } = require('../invoices/invoice.service');
const { canOverridePrice } = require('../../shared/utils/pricePermission');
const { mulMoney, toDecimal } = require('../../shared/utils/money');
const { getNextSequence } = require('../../shared/services/sequence.service');
const { logAudit } = require('../../shared/services/audit.service');

function httpErr(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

const listPrice = (product, priceList) => {
  const v = product.prices?.[String(priceList || 'CASH').toLowerCase()];
  return v === undefined || v === null ? null : toDecimal(v).toDecimalPlaces(4).toNumber();
};

/**
 * Prices the lines and works out the customer. Writes nothing.
 * A custom unitPrice needs SUPER_ADMIN or MANAGER (decided by role only).
 */
async function buildContent({ customerId, priceList, items, userRole }) {
  if (!Array.isArray(items) || items.length === 0) throw httpErr(400, 'Proforma must contain at least one item.');

  let customer = null;
  if (customerId) {
    customer = await Customer.findById(customerId);
    if (!customer) throw httpErr(404, 'Customer not found.');
    if (customer.isActive === false) throw httpErr(400, `Customer "${customer.name}" is inactive.`);
  }
  const effectivePriceList = String(priceList || customer?.type || 'CASH').toUpperCase();

  let usd = toDecimal(0);
  let kz = toDecimal(0);
  const lines = [];
  for (const raw of items) {
    const qty = toDecimal(raw.quantity);
    if (qty.lte(0)) throw httpErr(400, 'Item quantity must be greater than zero.');
    const product = await Product.findById(raw.productId);
    if (!product) throw httpErr(404, `Product not found: ${raw.productId}`);

    let unitPrice;
    if (raw.unitPrice !== undefined && raw.unitPrice !== null) {
      if (!canOverridePrice(userRole)) {
        throw httpErr(403, `Custom unitPrice is not permitted for product ${product.sku}.`);
      }
      const dec = toDecimal(raw.unitPrice);
      if (dec.lt(0)) throw httpErr(400, `Unit price cannot be negative for product ${product.sku}.`);
      unitPrice = dec.toDecimalPlaces(4).toNumber();
    } else {
      unitPrice = listPrice(product, effectivePriceList);
      if (unitPrice === null) throw httpErr(400, `Price list "${effectivePriceList}" not defined for product ${product.sku}.`);
    }
    const q = qty.toDecimalPlaces(6).toNumber();
    const lineTotal = mulMoney(q, unitPrice, 2);
    if (product.currency === 'USD') usd = usd.plus(lineTotal); else kz = kz.plus(lineTotal);
    lines.push({
      productId: product._id, skuSnapshot: product.sku, nameSnapshot: product.name,
      quantity: q, unitPrice, currency: product.currency, lineTotal,
    });
  }
  return {
    customer,
    priceList: effectivePriceList,
    items: lines,
    totals: { usd: usd.toDecimalPlaces(2).toNumber(), kz: kz.toDecimalPlaces(2).toNumber() },
  };
}

async function createProforma({ customerId = null, priceList = null, items, validUntil = null, notes = '', performedBy = null, userRole = null, date = new Date() }) {
  const built = await buildContent({ customerId, priceList, items, userRole });
  const number = await getNextSequence('PROFORMA', 'PRO');
  const doc = await Proforma.create({
    number,
    customerId: built.customer ? built.customer._id : null,
    customerNameSnapshot: built.customer ? built.customer.name : 'Walk-in Customer',
    priceList: built.priceList,
    date,
    validUntil,
    items: built.items,
    totals: built.totals,
    notes,
    createdBy: performedBy,
  });
  await logAudit({
    entityType: 'Proforma', entityId: doc._id, entityNumber: doc.number, action: 'CREATE',
    reason: notes || `Created proforma ${doc.number}`, before: null,
    after: { totals: doc.totals, itemsCount: doc.items.length }, performedBy, timestamp: date,
  });
  return doc;
}

// Only a DRAFT can be edited. Items are re-priced from scratch.
async function updateProforma({ id, customerId, priceList, items, validUntil, notes, performedBy = null, userRole = null }) {
  const doc = await Proforma.findById(id);
  if (!doc) throw httpErr(404, 'Proforma not found.');
  if (doc.status !== 'DRAFT') throw httpErr(400, `Proforma ${doc.number} is ${doc.status} and cannot be edited.`);

  const before = { totals: doc.totals, itemsCount: doc.items.length };
  const cust = customerId === undefined ? (doc.customerId ? String(doc.customerId) : null) : (customerId || null);
  if (items !== undefined || customerId !== undefined || priceList !== undefined) {
    const built = await buildContent({
      customerId: cust,
      priceList: priceList !== undefined ? priceList : (customerId === undefined ? doc.priceList : null),
      // No items sent: same products and quantities, priced again from the (new) price list.
      items: items !== undefined ? items : doc.items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
      userRole,
    });
    doc.customerId = built.customer ? built.customer._id : null;
    doc.customerNameSnapshot = built.customer ? built.customer.name : 'Walk-in Customer';
    doc.priceList = built.priceList;
    doc.items = built.items;
    doc.totals = built.totals;
  }
  if (validUntil !== undefined) doc.validUntil = validUntil;
  if (notes !== undefined) doc.notes = notes;
  await doc.save();
  await logAudit({
    entityType: 'Proforma', entityId: doc._id, entityNumber: doc.number, action: 'UPDATE',
    reason: `Updated proforma ${doc.number}`, before, after: { totals: doc.totals, itemsCount: doc.items.length }, performedBy,
  });
  return doc;
}

async function cancelProforma({ id, reason = '', performedBy = null }) {
  const doc = await Proforma.findOneAndUpdate(
    { _id: id, status: 'DRAFT' },
    { status: 'CANCELLED', cancelReason: String(reason || '').trim() },
    { returnDocument: 'after' }
  );
  if (!doc) {
    const cur = await Proforma.findById(id);
    if (!cur) throw httpErr(404, 'Proforma not found.');
    throw httpErr(400, `Proforma ${cur.number} is ${cur.status} and cannot be cancelled.`);
  }
  await logAudit({
    entityType: 'Proforma', entityId: doc._id, entityNumber: doc.number, action: 'CANCEL',
    reason: doc.cancelReason || `Cancelled proforma ${doc.number}`,
    before: { status: 'DRAFT' }, after: { status: 'CANCELLED' }, performedBy,
  });
  return doc;
}

/**
 * Convert a DRAFT proforma into a real invoice at the quoted prices.
 * Stock, customer balance and cashbox move now, through the normal invoice rules
 * (walk-in must be paid in full, credit limit, enough stock...).
 * A quoted price that differs from today's price list is a custom price, so only
 * SUPER_ADMIN or MANAGER can convert such a proforma.
 */
async function convertProforma({ id, payments = [], notes = '', performedBy = null, userRole = null, date = new Date() }) {
  const claimed = await Proforma.findOneAndUpdate(
    { _id: id, status: 'DRAFT' },
    { status: 'CONVERTING' },
    { returnDocument: 'after' }
  );
  if (!claimed) {
    const cur = await Proforma.findById(id);
    if (!cur) throw httpErr(404, 'Proforma not found.');
    throw httpErr(400, `Proforma ${cur.number} is ${cur.status}, only a draft can be converted.`);
  }

  try {
    if (claimed.validUntil && new Date(claimed.validUntil).getTime() < Date.now()) {
      throw httpErr(400, `Proforma ${claimed.number} expired on ${new Date(claimed.validUntil).toISOString().slice(0, 10)}. Edit the valid-until date first.`);
    }

    const lines = [];
    for (const it of claimed.items) {
      const product = await Product.findById(it.productId);
      const current = product ? listPrice(product, claimed.priceList) : null;
      const same = current !== null && toDecimal(current).eq(it.unitPrice);
      lines.push({ productId: it.productId, quantity: it.quantity, ...(same ? {} : { unitPrice: it.unitPrice }) });
    }

    const priceListType = ['CASH', 'CREDIT', 'WHOLESALE'].includes(claimed.priceList) ? claimed.priceList : 'CASH';
    const out = await createInvoice({
      customerId: claimed.customerId || null,
      isWalkIn: !claimed.customerId,
      type: priceListType,
      priceList: claimed.priceList,
      items: lines,
      payments,
      notes: notes || claimed.notes || `From proforma ${claimed.number}`,
      performedBy,
      date,
      userRole,
    });

    claimed.status = 'CONVERTED';
    claimed.invoiceId = out.invoice._id;
    claimed.invoiceNumber = out.invoice.number;
    await claimed.save();
    await logAudit({
      entityType: 'Proforma', entityId: claimed._id, entityNumber: claimed.number, action: 'POST',
      reason: `Converted to invoice ${out.invoice.number}`,
      before: { status: 'DRAFT' }, after: { status: 'CONVERTED', invoiceNumber: out.invoice.number }, performedBy,
    });
    return { proforma: claimed, invoice: out.invoice, items: out.items, payments: out.payments };
  } catch (err) {
    await Proforma.updateOne({ _id: claimed._id, status: 'CONVERTING' }, { status: 'DRAFT' });
    throw err;
  }
}

module.exports = { createProforma, updateProforma, cancelProforma, convertProforma };
