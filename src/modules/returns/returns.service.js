const ReturnInvoice = require('./returnInvoice');
const Customer = require('../customers/customer');
const Product = require('../inventory/product');
const Cashbox = require('../treasury/cashbox');
const Invoice = require('../invoices/invoice');
const InvoiceItem = require('../invoices/invoiceItems');
const { receiveStock, deductStock } = require('../inventory/inventory.service');
const { resolveWarehouse } = require('../warehouses/warehouses.core');
const CashMove = require('../treasury/cashMove');
const { recordCashMovement } = require('../treasury/treasury.service');
const { runInTransaction } = require('../../shared/utils/transaction');
const { addMoney, subMoney, mulMoney, toDecimal } = require('../../shared/utils/money');
const { assertValidCurrency, assertSameCurrency, assertNoConversion } = require('../../shared/utils/guards');
const { getNextSequence } = require('../../shared/services/sequence.service');
const { logAudit } = require('../../shared/services/audit.service');
const { canOverridePrice } = require('../../shared/utils/pricePermission');

function normalizeCurrency(curr) {
    if (!curr) return curr;
    const trimmed = String(curr).trim();
    if (trimmed.toUpperCase() === 'USD') return 'USD';
    if (trimmed.toUpperCase() === 'KZ') return 'Kz';
    return trimmed;
}

/**
 * Converts `amount` between USD and Kz using a manually entered `rate` (Kz per 1 USD).
 * - Same currency: returns amount unchanged (rate = 1)
 * - USD -> Kz: amount * rate
 * - Kz -> USD: amount / rate
 */
function convertWithManualRate(amount, fromCurrency, toCurrency, manualRate, decimals = 2) {
    const amtDec = toDecimal(amount);
    if (amtDec.lte(0)) {
        const err = new Error('Amount must be greater than zero.');
        err.statusCode = 400;
        throw err;
    }

    const from = normalizeCurrency(fromCurrency);
    const to = normalizeCurrency(toCurrency);
    assertValidCurrency(from, 'source currency');
    assertValidCurrency(to, 'target currency');

    if (from === to) {
        return {
            convertedAmount: amtDec.toDecimalPlaces(decimals).toNumber(),
            rateUsed: 1,
        };
    }

    const rateDec = toDecimal(manualRate);
    if (!manualRate || rateDec.lte(0)) {
        const err = new Error(`Manual exchangeRate (Kz per USD) is required to convert ${from} to ${to}.`);
        err.statusCode = 400;
        throw err;
    }

    const resultDec =
        from === 'USD' && to === 'Kz' ? amtDec.times(rateDec) : amtDec.div(rateDec);

    return {
        convertedAmount: resultDec.toDecimalPlaces(decimals).toNumber(),
        rateUsed: rateDec.toDecimalPlaces(6).toNumber(),
    };
}

function resolveReturnUnitPrice(product, priceList = 'CASH', explicitPrice = null, canOverride = false) {
    if (explicitPrice !== null && explicitPrice !== undefined) {
        if (!canOverride) {
            const err = new Error(`Custom unitPrice is not permitted for product ${product.sku}. Price must come from price list "${priceList}".`);
            err.statusCode = 403;
            throw err;
        }
        const dec = toDecimal(explicitPrice);
        if (dec.lt(0)) {
            const err = new Error(`Return unit price cannot be negative for product ${product.sku}.`);
            err.statusCode = 400;
            throw err;
        }
        return dec.toDecimalPlaces(4).toNumber();
    }

    const key = String(priceList || 'CASH').toLowerCase();
    const mapped = product.prices?.[key];
    if (mapped === undefined || mapped === null) {
        const err = new Error(`Price list "${priceList}" not defined for product ${product.sku}.`);
        err.statusCode = 400;
        throw err;
    }
    return toDecimal(mapped).toDecimalPlaces(4).toNumber();
}

function httpErr(statusCode, message) {
    const err = new Error(message);
    err.statusCode = statusCode;
    return err;
}

/** Quantity already returned per product for one invoice: { productId: qty } */
async function getReturnedQtyByProduct(invoiceId, session = null) {
    const q = ReturnInvoice.find({ invoiceId, status: { $ne: 'CANCELLED' } });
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

/**
 * What was sold per product on one invoice: { productId: { qty, unitPrice, unitCost, discountPercent } }.
 * A product can be on more than one line with different discounts, so the discount kept here is the weighted one:
 * netTotal / grossTotal. Refunding any quantity at that rate returns exactly what was paid for those units.
 */
async function getSoldByProduct(invoiceId, session = null) {
    const q = InvoiceItem.find({ invoiceId });
    if (session) q.session(session);
    const rows = await q;
    const out = {};
    for (const r of rows) {
        const k = String(r.productId);
        if (!out[k]) out[k] = { qty: 0, unitPrice: r.unitPrice, unitCost: r.unitCostSnapshot || 0, gross: 0, net: 0 };
        out[k].qty = toDecimal(out[k].qty).plus(r.quantity).toNumber();
        out[k].gross = toDecimal(out[k].gross).plus(toDecimal(r.quantity).times(r.unitPrice)).toNumber();
        out[k].net = toDecimal(out[k].net).plus(r.lineTotal || 0).toNumber();
    }
    for (const k of Object.keys(out)) {
        const g = toDecimal(out[k].gross);
        out[k].discountPercent = g.gt(0)
            ? toDecimal(1).minus(toDecimal(out[k].net).div(g)).times(100).toDecimalPlaces(2).toNumber()
            : 0;
    }
    return out;
}

async function createReturnInvoice({
    invoiceId = null,
    customerId = null,
    priceList = null,
    items = [],
    refunds = [],
    reason = '',
    performedBy = null,
    date = new Date(),
    userRole = null,
    warehouseId = null,
    // A draft brings the number it was given when it was saved, so a posted return keeps that number.
    number = null,
}) {
    if (!Array.isArray(items) || items.length === 0) {
        const err = new Error('Return invoice must contain at least one item.');
        err.statusCode = 400;
        throw err;
    }

    const canOverride = canOverridePrice(userRole);

    return runInTransaction(async (session) => {
        let customer = null;
        if (customerId) {
            customer = await Customer.findById(customerId).session(session);
            if (!customer) {
                const err = new Error('Customer not found.');
                err.statusCode = 404;
                throw err;
            }
        }

        // Linked return: the invoice decides the customer, the price and how much can still come back.
        let linkedInvoice = null;
        let sold = null;
        let alreadyReturned = null;
        const requestedByProduct = {};
        if (invoiceId) {
            linkedInvoice = await Invoice.findById(invoiceId).session(session);
            if (!linkedInvoice) throw httpErr(404, 'Invoice not found.');
            if (linkedInvoice.status === 'CANCELLED') {
                throw httpErr(400, `Invoice ${linkedInvoice.number} is cancelled, nothing can be returned from it.`);
            }
            if (customerId && String(customerId) !== String(linkedInvoice.customerId || '')) {
                throw httpErr(400, 'customerId does not match the invoice customer.');
            }
            if (linkedInvoice.customerId) {
                customer = await Customer.findById(linkedInvoice.customerId).session(session);
            }
            sold = await getSoldByProduct(linkedInvoice._id, session);
            alreadyReturned = await getReturnedQtyByProduct(linkedInvoice._id, session);
        }

        const effectivePriceList = priceList || customer?.type || 'CASH';
        const returnNumber = number || await getNextSequence('RETURN', 'RET', session);

        let totalsUsd = toDecimal(0);
        let totalsKz = toDecimal(0);
        const processedItems = [];

        // Goods go back into the warehouse the request names, else the one the invoice was sold from, else the main warehouse.
        const backTo = await resolveWarehouse(warehouseId || (linkedInvoice ? linkedInvoice.warehouseId : null) || null, session);
        for (const rawItem of items) {
            const qtyDec = toDecimal(rawItem.quantity);
            if (qtyDec.lte(0)) {
                const err = new Error('Return item quantity must be greater than zero.');
                err.statusCode = 400;
                throw err;
            }

            const product = await Product.findById(rawItem.productId).session(session);
            if (!product) {
                const err = new Error(`Product not found: ${rawItem.productId}`);
                err.statusCode = 404;
                throw err;
            }

            assertValidCurrency(product.currency, `product ${product.sku}`);
            if (rawItem.currency) {
                assertSameCurrency(
                    product.currency,
                    normalizeCurrency(rawItem.currency),
                    `return item (${product.sku})`
                );
            }

            const stockBucket = rawItem.stockBucket === 'DAMAGED' ? 'DAMAGED' : 'AVAILABLE';
            const cleanQty = qtyDec.toDecimalPlaces(6).toNumber();

            let unitPrice;
            let discountPercent = 0;
            let linkedCost = null;
            if (linkedInvoice) {
                const key = String(product._id);
                const line = sold[key];
                if (!line) throw httpErr(400, `Product ${product.sku} is not on invoice ${linkedInvoice.number}.`);
                if (rawItem.unitPrice !== undefined && rawItem.unitPrice !== null) {
                    throw httpErr(400, 'A return from an invoice uses the invoice price; unitPrice cannot be set.');
                }
                requestedByProduct[key] = toDecimal(requestedByProduct[key] || 0).plus(cleanQty).toNumber();
                const left = toDecimal(line.qty).minus(alreadyReturned[key] || 0);
                if (toDecimal(requestedByProduct[key]).gt(left)) {
                    throw httpErr(400, `Cannot return ${requestedByProduct[key]} of ${product.sku}: only ${left.toNumber()} left to return on invoice ${linkedInvoice.number}.`);
                }
                unitPrice = line.unitPrice;
                // The refund follows what the customer paid: a line sold with a discount comes back net of it.
                discountPercent = line.discountPercent || 0;
                linkedCost = line.unitCost;
            } else {
                unitPrice = resolveReturnUnitPrice(product, effectivePriceList, rawItem.unitPrice, canOverride);
            }
            const lineTotal = discountPercent
                ? toDecimal(mulMoney(cleanQty, unitPrice, 2)).times(toDecimal(100 - discountPercent)).div(100).toDecimalPlaces(2).toNumber()
                : mulMoney(cleanQty, unitPrice, 2);
            // A damaged item is accepted back into the damaged bucket but without credit: it still leaves the
            // customer's hands and still counts as returned, and the customer is paid nothing for it. The line
            // reads unit price 0.00 and line 0.00, which is what the printed return shows.
            const damaged = stockBucket === 'DAMAGED';
            const creditedLineTotal = damaged ? 0 : lineTotal;

            const returnUnitCost =
                rawItem.unitCost !== undefined && rawItem.unitCost !== null
                    ? toDecimal(rawItem.unitCost).toDecimalPlaces(4).toNumber()
                    : (linkedCost !== null ? linkedCost : product.cost);

            await receiveStock(
                {
                    productId: product._id,
                    quantity: cleanQty,
                    warehouseId: backTo.id,
                    unitCost: returnUnitCost,
                    currency: product.currency,
                    stockBucket,
                    referenceType: 'RETURN',
                    referenceNumber: returnNumber,
                    reason: reason || `Return ${returnNumber} (${stockBucket})`,
                    performedBy,
                    date,
                },
                session
            );

            if (product.currency === 'USD') {
                totalsUsd = totalsUsd.plus(creditedLineTotal);
            } else {
                totalsKz = totalsKz.plus(creditedLineTotal);
            }

            processedItems.push({
                productId: product._id,
                skuSnapshot: product.sku,
                nameSnapshot: product.name,
                stockBucket,
                quantity: cleanQty,
                unitPrice: damaged ? 0 : unitPrice,
                discountPercent: damaged ? 0 : discountPercent,
                currency: product.currency,
                lineTotal: creditedLineTotal,
                unitCostSnapshot: returnUnitCost,
            });
        }

        const finalTotals = {
            usd: totalsUsd.toDecimalPlaces(2).toNumber(),
            kz: totalsKz.toDecimalPlaces(2).toNumber(),
        };

        let refundedUsd = toDecimal(0);
        let refundedKz = toDecimal(0);

        for (const ref of refunds) {
            const amtDec = toDecimal(ref.amount);
            if (amtDec.lte(0)) {
                const err = new Error('Refund amount must be greater than zero.');
                err.statusCode = 400;
                throw err;
            }

            const cashbox = await Cashbox.findById(ref.cashboxId).session(session);
            if (!cashbox) {
                const err = new Error('Refund cashbox not found.');
                err.statusCode = 404;
                throw err;
            }

            assertValidCurrency(cashbox.currency, 'refund cashbox currency');
            const refCurr = normalizeCurrency(ref.currency || cashbox.currency);
            assertValidCurrency(refCurr, 'refund currency');
            const targetReturnCurr = normalizeCurrency(ref.targetCurrency || refCurr);
            assertValidCurrency(targetReturnCurr, 'target return currency');

            assertNoConversion(refCurr, cashbox.currency, 'a return refund');
            assertNoConversion(refCurr, targetReturnCurr, 'a return refund');

            const { convertedAmount: cashboxAmtRounded } = convertWithManualRate(
                amtDec,
                refCurr,
                cashbox.currency,
                ref.exchangeRate,
                2
            );

            const { convertedAmount: returnCurrAmtRounded } = convertWithManualRate(
                amtDec,
                refCurr,
                targetReturnCurr,
                ref.exchangeRate,
                2
            );

            await recordCashMovement(
                {
                    cashboxId: cashbox._id,
                    direction: 'OUT',
                    amount: cashboxAmtRounded,
                    currency: cashbox.currency,
                    category: 'RETURN_REFUND',
                    referenceType: 'RETURN',
                    referenceNumber: returnNumber,
                    description: ref.notes || reason || `Cash refund for return ${returnNumber}`,
                    reason: reason || `Return refund ${returnNumber}`,
                    performedBy,
                    date,
                },
                session
            );

            if (targetReturnCurr === 'USD') {
                refundedUsd = refundedUsd.plus(returnCurrAmtRounded);
            } else {
                refundedKz = refundedKz.plus(returnCurrAmtRounded);
            }
        }

        const finalRefunded = {
            usd: refundedUsd.toDecimalPlaces(2).toNumber(),
            kz: refundedKz.toDecimalPlaces(2).toNumber(),
        };

        if (
            toDecimal(finalRefunded.usd).gt(finalTotals.usd) ||
            toDecimal(finalRefunded.kz).gt(finalTotals.kz)
        ) {
            const err = new Error('Refunded amount cannot exceed return invoice totals.');
            err.statusCode = 400;
            throw err;
        }

        if (linkedInvoice && !customer) {
            // Walk-in sale was paid in cash, so the money goes back in cash.
            if (!toDecimal(finalRefunded.usd).eq(finalTotals.usd) || !toDecimal(finalRefunded.kz).eq(finalTotals.kz)) {
                throw httpErr(400, 'A return from a walk-in invoice must be refunded in full from a cashbox.');
            }
        }

        const finalCredited = customer
            ? {
                usd: subMoney(finalTotals.usd, finalRefunded.usd, 2),
                kz: subMoney(finalTotals.kz, finalRefunded.kz, 2),
            }
            : { usd: 0, kz: 0 };

        // The customer owes less by the whole return, not just the part that was credited: a cash
        // refund hands money back, so the debt it was paid against has to come down with it.
        const debtReduction = customer ? { usd: finalTotals.usd, kz: finalTotals.kz } : { usd: 0, kz: 0 };

        const returnDoc = new ReturnInvoice({
            number: returnNumber,
            warehouseId: backTo.id,
            invoiceId: linkedInvoice ? linkedInvoice._id : null,
            invoiceNumber: linkedInvoice ? linkedInvoice.number : '',
            customerId: customer ? customer._id : null,
            customerNameSnapshot: customer ? customer.name : 'Walk-in Customer',
            date,
            items: processedItems,
            totals: finalTotals,
            refundedAmount: finalRefunded,
            creditedAmount: finalCredited,
            debtReduction,
            reason,
            createdBy: performedBy,
        });

        await returnDoc.save({ session });

        if (customer) {
            customer.balances.usd = subMoney(customer.balances.usd, debtReduction.usd, 2);
            customer.balances.kz = subMoney(customer.balances.kz, debtReduction.kz, 2);

            if (toDecimal(customer.balances.usd).lt(0)) {
                const excessUsd = toDecimal(customer.balances.usd).abs().toDecimalPlaces(2).toNumber();
                customer.creditBalances.usd = addMoney(customer.creditBalances.usd, excessUsd, 2);
                customer.balances.usd = 0;
            }
            if (toDecimal(customer.balances.kz).lt(0)) {
                const excessKz = toDecimal(customer.balances.kz).abs().toDecimalPlaces(2).toNumber();
                customer.creditBalances.kz = addMoney(customer.creditBalances.kz, excessKz, 2);
                customer.balances.kz = 0;
            }

            await customer.save({ session });
        }

        await logAudit(
            {
                entityType: 'ReturnInvoice',
                entityId: returnDoc._id,
                entityNumber: returnDoc.number,
                action: 'CREATE',
                reason: reason || `Created standalone return ${returnDoc.number}`,
                before: null,
                after: {
                    number: returnDoc.number,
                    totals: returnDoc.totals,
                    refundedAmount: returnDoc.refundedAmount,
                    creditedAmount: returnDoc.creditedAmount,
                    itemsCount: processedItems.length,
                },
                performedBy,
                timestamp: date,
            },
            session
        );

        return {
            returnInvoice: returnDoc,
            items: processedItems,
            customer,
        };
    });
}

/**
 * Cancels a posted return. All or nothing:
 * - takes the returned goods back out of the bucket they went into (refused if that stock is gone),
 * - puts every cash refund back into the cashbox it came from,
 * - gives the customer's account back whatever debt the return had taken off (refunded part included).
 * The invoice itself is never edited: its "returned" figure simply stops counting this return.
 */
async function cancelReturnInvoice({ returnId, reason = '', performedBy = null, date = new Date() }) {
    return runInTransaction(async (session) => {
        const ret = await ReturnInvoice.findById(returnId).session(session);
        if (!ret) throw httpErr(404, 'Return not found.');
        if (ret.status === 'CANCELLED') throw httpErr(400, `Return ${ret.number} is already cancelled.`);

        const note = String(reason || '').trim() || `Cancelled return ${ret.number}`;
        const before = { status: ret.status, totals: ret.totals, refundedAmount: ret.refundedAmount, creditedAmount: ret.creditedAmount };

        // 1. Stock out again.
        for (const it of ret.items) {
            try {
                await deductStock({
                    productId: it.productId,
                    quantity: it.quantity,
                    unitCost: it.unitCostSnapshot || 0,
                    currency: it.currency,
                    stockBucket: it.stockBucket,
                    referenceType: 'ADJUSTMENT',
                    referenceNumber: ret.number,
                    reason: `${note} (return ${ret.number} cancelled)`,
                    allowInactiveProduct: true,
                    warehouseId: ret.warehouseId || null,
                    allowInactiveWarehouse: true,
                    performedBy,
                    date,
                }, session);
            } catch (e) {
                if (e && e.statusCode && e.statusCode < 500) {
                    throw httpErr(400, `Return ${ret.number} cannot be cancelled: ${e.message}`);
                }
                throw e;
            }
        }

        // 2. Refunds back into the cashboxes they left.
        const refunds = await CashMove.find({
            referenceType: 'RETURN', referenceNumber: ret.number, category: 'RETURN_REFUND', direction: 'OUT',
        }).session(session);
        for (const m of refunds) {
            await recordCashMovement({
                cashboxId: m.cashboxId,
                direction: 'IN',
                amount: m.amount,
                currency: m.currency,
                category: 'REVERSAL',
                referenceType: 'RETURN',
                referenceId: ret._id,
                referenceNumber: ret.number,
                description: `${note} (refund paid back)`,
                reason: note,
                performedBy,
                date,
            }, session);
        }

        // 3. Customer account. Whatever the return took off the debt goes back: credit balances first,
        // then the debt itself. Returns posted before debtReduction existed only credited their part.
        if (ret.customerId) {
            const cust = await Customer.findById(ret.customerId).session(session);
            if (cust) {
                const restore = ret.debtReduction && (ret.debtReduction.usd || ret.debtReduction.kz)
                    ? ret.debtReduction : ret.creditedAmount;
                for (const k of ['usd', 'kz']) {
                    let c = toDecimal(restore[k]);
                    if (c.lte(0)) continue;
                    const credit = toDecimal(cust.creditBalances[k] || 0);
                    const fromCredit = credit.lt(c) ? credit : c;
                    if (fromCredit.gt(0)) {
                        cust.creditBalances[k] = subMoney(cust.creditBalances[k], fromCredit.toNumber(), 2);
                        c = c.minus(fromCredit);
                    }
                    if (c.gt(0)) cust.balances[k] = addMoney(cust.balances[k], c.toNumber(), 2);
                }
                await cust.save({ session });
            }
        }

        ret.status = 'CANCELLED';
        ret.cancelReason = note;
        ret.cancelledAt = date;
        await ret.save({ session });

        await logAudit({
            entityType: 'ReturnInvoice', entityId: ret._id, entityNumber: ret.number,
            action: 'CANCEL', reason: note,
            before, after: { status: 'CANCELLED', refundsPaidBack: refunds.length },
            performedBy, timestamp: date,
        }, session);

        return { returnInvoice: ret };
    });
}

module.exports = {
    cancelReturnInvoice,
    createReturnInvoice,
    getReturnedQtyByProduct,
    convertWithManualRate,
};