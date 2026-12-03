const mongoose = require('mongoose');
const PurchaseOrder = require('../purchasing/purchaseOrder');
const Supplier = require('../suppliers/supplier');
const Product = require('../inventory/product');
const PurchaseReturn = require('./purchaseReturn');
const { receiveStock, deductStock } = require('../inventory/inventory.service');
const { runInTransaction } = require('../../shared/utils/transaction');
const { addMoney, subMoney, mulMoney, toDecimal } = require('../../shared/utils/money');
const { assertValidCurrency } = require('../../shared/utils/guards');
const { getNextSequence } = require('../../shared/services/sequence.service');
const { logAudit } = require('../../shared/services/audit.service');

const { PURCHASE_RETURN_PREFIX } = require('./purchaseReturn');

const SOURCE_TYPES = ['CONTAINER_RECEIPT', 'LOCAL_PURCHASE'];
const httpErr = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const balanceKey = (currency) => (currency === 'USD' ? 'usd' : 'kz');

function validId(id) {
    return mongoose.Types.ObjectId.isValid(id);
}

/** Loads the document the goods came from and refuses anything that was never received. */
async function loadSource(sourceId, session = null) {
    if (!validId(sourceId)) throw httpErr(400, 'Invalid source document id.');
    const src = await PurchaseOrder.findById(sourceId).session(session);
    if (!src || !SOURCE_TYPES.includes(src.type)) {
        throw httpErr(404, 'Purchase document not found. A purchase return is made against a received container or a local purchase.');
    }
    if (src.status === 'CANCELLED') {
        throw httpErr(400, `Purchase document ${src.number} is cancelled.`);
    }
    if (src.status === 'DRAFT' || src.status === 'AWAITING_RECEIPT') {
        throw httpErr(400, `Purchase document ${src.number} has not been received yet (status ${src.status}).`);
    }
    return src;
}

/** How much of one source line actually came into stock. */
function receivedQuantity(item, sourceType) {
    if (sourceType === 'CONTAINER_RECEIPT') {
        const total = toDecimal(item.availableQuantity || 0).plus(toDecimal(item.damagedQuantity || 0));
        return total.gt(0) ? total.toNumber() : toDecimal(item.quantity || 0).toNumber();
    }
    return toDecimal(item.quantity || 0).toNumber();
}

/** Cost the goods leave stock at, in the product's own currency, and the supplier price in the document currency. */
function costOf(item, sourceType, sourceCurrency) {
    if (sourceType === 'CONTAINER_RECEIPT') {
        return {
            stockCost: toDecimal(item.landedUnitCost || item.unitCost || 0).toNumber(),
            stockCurrency: item.landedCurrency || sourceCurrency,
            payableUnitCost: toDecimal(item.unitCost || 0).toNumber(),
        };
    }
    return {
        stockCost: toDecimal(item.unitCost || 0).toNumber(),
        stockCurrency: sourceCurrency,
        payableUnitCost: toDecimal(item.unitCost || 0).toNumber(),
    };
}

/** Quantity already returned per product for one source document: { productId: qty } */
async function returnedQtyByProduct(sourceId, session = null) {
    const q = PurchaseReturn.find({ sourceId, status: { $ne: 'CANCELLED' } });
    if (session) q.session(session);
    const docs = await q;
    const out = {};
    for (const d of docs) {
        for (const it of d.items) {
            const k = String(it.productId);
            out[k] = toDecimal(out[k] || 0).plus(it.quantity).toNumber();
        }
    }
    return out;
}

/** What can still be returned from one document, line by line. */
async function getReturnable(sourceId, session = null) {
    const src = await loadSource(sourceId, session);
    const already = await returnedQtyByProduct(src._id, session);
    const lines = [];
    for (const item of src.items) {
        const received = receivedQuantity(item, src.type);
        const returned = toDecimal(already[String(item.productId)] || 0).toNumber();
        const remaining = toDecimal(received).minus(returned).toDecimalPlaces(6).toNumber();
        const cost = costOf(item, src.type, src.currency);
        lines.push({
            productId: String(item.productId),
            sku: item.skuSnapshot || '',
            name: item.nameSnapshot || '',
            receivedQuantity: received,
            returnedQuantity: returned,
            remainingQuantity: remaining > 0 ? remaining : 0,
            unitCost: cost.payableUnitCost,
            stockCost: cost.stockCost,
            currency: src.currency,
            stockCurrency: cost.stockCurrency,
        });
    }
    return {
        source: {
            id: String(src._id),
            number: src.number,
            type: src.type,
            supplierId: String(src.supplierId),
            supplier: src.supplierNameSnapshot || '',
            currency: src.currency,
            warehouseId: src.warehouseId ? String(src.warehouseId) : null,
            date: src.date,
        },
        lines,
    };
}

/** The received documents a return can be made against (newest first). */
async function listSources({ supplierId = null, search = '', limit = 50 } = {}) {
    const q = { type: { $in: SOURCE_TYPES }, status: { $in: ['RECEIVED', 'PARTIAL'] } };
    if (supplierId) {
        if (!validId(supplierId)) throw httpErr(400, 'Invalid supplierId.');
        q.supplierId = supplierId;
    }
    if (search) {
        const esc = String(search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        q.$or = [{ number: new RegExp(esc, 'i') }, { supplierNameSnapshot: new RegExp(esc, 'i') }];
    }
    const rows = await PurchaseOrder.find(q).sort({ date: -1 }).limit(Math.min(Number(limit) || 50, 200)).lean();
    return rows.map((r) => ({
        id: String(r._id),
        number: r.number,
        type: r.type,
        supplierId: String(r.supplierId),
        supplier: r.supplierNameSnapshot || '',
        currency: r.currency,
        warehouseId: r.warehouseId ? String(r.warehouseId) : null,
        date: r.date,
        itemsCount: (r.items || []).length,
    }));
}

/**
 * Posts a purchase return: takes the goods out of stock at the cost they came in at, and takes the same
 * amount off what we owe the supplier in the document's own currency. If the return is bigger than what
 * we owe, the rest becomes supplier credit. No conversion happens anywhere in here.
 */
async function createPurchaseReturn({
    sourceId,
    warehouseId = null,
    items = [],
    reason = '',
    performedBy = null,
    date = new Date(),
}) {
    return runInTransaction(async (session) => {
        const src = await loadSource(sourceId, session);
        if (!Array.isArray(items) || items.length === 0) {
            throw httpErr(400, 'A purchase return needs at least one item.');
        }

        const supplier = await Supplier.findById(src.supplierId).session(session);
        if (!supplier) throw httpErr(404, 'Supplier not found.');

        assertValidCurrency(src.currency, `purchase document ${src.number}`);
        const already = await returnedQtyByProduct(src._id, session);

        const seen = new Set();
        const prepared = [];
        for (const raw of items) {
            if (!raw || !raw.productId) throw httpErr(400, 'Each item needs a productId.');
            if (!validId(raw.productId)) throw httpErr(400, `Invalid productId: ${raw.productId}.`);
            const key = String(raw.productId);
            if (seen.has(key)) throw httpErr(400, `Product ${key} appears twice in the return.`);
            seen.add(key);

            const qtyDec = toDecimal(raw.quantity);
            if (qtyDec.lte(0)) throw httpErr(400, 'Every returned quantity must be greater than zero.');

            const sourceItem = src.items.find((i) => String(i.productId) === key);
            if (!sourceItem) {
                throw httpErr(400, `Product ${key} is not part of ${src.number}.`);
            }

            const received = toDecimal(receivedQuantity(sourceItem, src.type));
            const returned = toDecimal(already[key] || 0);
            const remaining = received.minus(returned);
            if (qtyDec.gt(remaining)) {
                throw httpErr(
                    400,
                    `Return quantity ${qtyDec.toNumber()} for ${sourceItem.skuSnapshot || key} exceeds what can still be returned ` +
                        `from ${src.number} (received ${received.toNumber()}, already returned ${returned.toNumber()}, remaining ${remaining.toNumber()}).`
                );
            }

            const product = await Product.findById(key).session(session);
            if (!product) throw httpErr(404, `Product ${key} not found.`);

            const cost = costOf(sourceItem, src.type, src.currency);
            assertValidCurrency(cost.stockCurrency, `returned stock (${product.sku})`);
            const cleanQty = qtyDec.toDecimalPlaces(6).toNumber();
            const lineTotal = mulMoney(cleanQty, cost.payableUnitCost, 2);

            prepared.push({
                product,
                quantity: cleanQty,
                unitCost: cost.stockCost,
                currency: cost.stockCurrency,
                payableUnitCost: cost.payableUnitCost,
                lineTotal,
                sourceQuantity: received.toNumber(),
                skuSnapshot: sourceItem.skuSnapshot || product.sku,
                nameSnapshot: sourceItem.nameSnapshot || product.name,
            });
        }

        const totalAmount = prepared
            .reduce((sum, p) => sum.plus(toDecimal(p.lineTotal)), toDecimal(0))
            .toDecimalPlaces(2)
            .toNumber();
        const number = await getNextSequence('PURCHASE_RETURN', PURCHASE_RETURN_PREFIX, session);

        for (const entry of prepared) {
            await deductStock(
                {
                    productId: entry.product._id,
                    quantity: entry.quantity,
                    unitCost: entry.unitCost,
                    currency: entry.currency,
                    stockBucket: 'AVAILABLE',
                    referenceType: 'PURCHASE_RETURN',
                    referenceNumber: number,
                    reason: reason || `Purchase return ${number} (${src.number})`,
                    warehouseId,
                    // The goods are already ours; a product switched off afterwards must not block the return.
                    allowInactiveProduct: true,
                    performedBy,
                    date,
                },
                session
            );
        }

        const key = balanceKey(src.currency);
        const owed = toDecimal(supplier.balances[key] || 0);
        const payableReductionDec = owed.gt(0) ? DecimalMin(owed, toDecimal(totalAmount)) : toDecimal(0);
        const creditCreatedDec = toDecimal(totalAmount).minus(payableReductionDec);
        supplier.balances[key] = subMoney(owed, payableReductionDec, 2);
        if (creditCreatedDec.gt(0)) {
            supplier.creditBalances[key] = addMoney(supplier.creditBalances[key] || 0, creditCreatedDec, 2);
        }
        await supplier.save({ session });

        const [doc] = await PurchaseReturn.create(
            [
                {
                    number,
                    supplierId: supplier._id,
                    supplierNameSnapshot: src.supplierNameSnapshot || supplier.name,
                    sourceType: src.type,
                    sourceId: src._id,
                    sourceNumber: src.number,
                    warehouseId,
                    currency: src.currency,
                    items: prepared.map((p) => ({
                        productId: p.product._id,
                        skuSnapshot: p.skuSnapshot,
                        nameSnapshot: p.nameSnapshot,
                        quantity: p.quantity,
                        unitCost: p.unitCost,
                        currency: p.currency,
                        payableUnitCost: p.payableUnitCost,
                        lineTotal: p.lineTotal,
                        sourceQuantity: p.sourceQuantity,
                    })),
                    totalAmount,
                    supplierEffect: {
                        currency: src.currency,
                        payableReduction: payableReductionDec.toDecimalPlaces(2).toNumber(),
                        creditCreated: creditCreatedDec.toDecimalPlaces(2).toNumber(),
                    },
                    status: 'POSTED',
                    reason,
                    date,
                    createdBy: performedBy,
                },
            ],
            { session }
        );

        await logAudit(
            {
                entityType: 'PurchaseReturn',
                entityId: doc._id,
                entityNumber: doc.number,
                action: 'CREATE',
                reason: reason || `Purchase return ${doc.number} against ${src.number}`,
                before: null,
                after: {
                    number: doc.number,
                    sourceNumber: src.number,
                    currency: doc.currency,
                    totalAmount: doc.totalAmount,
                    supplierEffect: doc.supplierEffect,
                    supplierBalances: { usd: supplier.balances.usd, kz: supplier.balances.kz },
                    supplierCredit: { usd: supplier.creditBalances.usd, kz: supplier.creditBalances.kz },
                },
                performedBy,
                timestamp: date,
            },
            session
        );

        return { purchaseReturn: doc, supplier, source: src };
    });
}

function DecimalMin(a, b) {
    return a.lte(b) ? a : b;
}

/** Puts the goods back into the same warehouse and restores the supplier exactly as the posting changed it. */
async function cancelPurchaseReturn({ purchaseReturnId, reason = '', performedBy = null, date = new Date() }) {
    return runInTransaction(async (session) => {
        if (!validId(purchaseReturnId)) throw httpErr(400, 'Invalid purchase return id.');
        const doc = await PurchaseReturn.findById(purchaseReturnId).session(session);
        if (!doc) throw httpErr(404, 'Purchase return not found.');
        if (doc.status !== 'POSTED') {
            throw httpErr(400, `Purchase return ${doc.number} is already ${doc.status.toLowerCase()}.`);
        }

        const supplier = await Supplier.findById(doc.supplierId).session(session);
        if (!supplier) throw httpErr(404, 'Supplier not found.');
        const before = {
            status: doc.status,
            supplierBalances: { usd: supplier.balances.usd, kz: supplier.balances.kz },
            supplierCredit: { usd: supplier.creditBalances.usd, kz: supplier.creditBalances.kz },
        };

        for (const item of doc.items) {
            await receiveStock(
                {
                    productId: item.productId,
                    quantity: item.quantity,
                    unitCost: item.unitCost,
                    currency: item.currency,
                    stockBucket: 'AVAILABLE',
                    referenceType: 'PURCHASE_RETURN',
                    referenceNumber: doc.number,
                    reason: reason || `Cancel of purchase return ${doc.number}`,
                    warehouseId: doc.warehouseId,
                    allowInactiveProduct: true,
                    allowInactiveWarehouse: true,
                    performedBy,
                    date,
                },
                session
            );
        }

        const key = balanceKey(doc.supplierEffect?.currency || doc.currency);
        const payableBack = toDecimal(doc.supplierEffect?.payableReduction || 0);
        const creditBack = toDecimal(doc.supplierEffect?.creditCreated || 0);
        const currentCredit = toDecimal(supplier.creditBalances[key] || 0);
        const creditTakenBack = DecimalMin(creditBack, currentCredit);
        // If the credit was partly used in the meantime, the part that cannot come off the credit goes back on what we owe.
        const toPayable = payableBack.plus(creditBack.minus(creditTakenBack));

        supplier.balances[key] = addMoney(supplier.balances[key] || 0, toPayable, 2);
        supplier.creditBalances[key] = subMoney(currentCredit, creditTakenBack, 2);
        await supplier.save({ session });

        doc.status = 'CANCELLED';
        doc.cancelReason = reason;
        doc.cancelledAt = date;
        doc.cancelledBy = performedBy;
        await doc.save({ session });

        await logAudit(
            {
                entityType: 'PurchaseReturn',
                entityId: doc._id,
                entityNumber: doc.number,
                action: 'CANCEL',
                reason: reason || `Cancelled purchase return ${doc.number}`,
                before,
                after: {
                    status: 'CANCELLED',
                    supplierBalances: { usd: supplier.balances.usd, kz: supplier.balances.kz },
                    supplierCredit: { usd: supplier.creditBalances.usd, kz: supplier.creditBalances.kz },
                },
                performedBy,
                timestamp: date,
            },
            session
        );

        return { purchaseReturn: doc, supplier };
    });
}

module.exports = {
    SOURCE_TYPES,
    loadSource,
    getReturnable,
    listSources,
    createPurchaseReturn,
    cancelPurchaseReturn,
    returnedQtyByProduct,
};
