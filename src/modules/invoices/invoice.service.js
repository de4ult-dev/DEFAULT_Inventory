const Invoice = require('./invoice');
const InvoiceItem = require('./invoiceItems');
const Payment = require('./payment');
const Customer = require('../customers/customer');
const Product = require('../inventory/product');
const Cashbox = require('../treasury/cashbox');
const { deductStock, receiveStock } = require('../inventory/inventory.service');
const { resolveWarehouse } = require('../warehouses/warehouses.core');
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

/**
 * A line discount, in percent. It is a price concession, so giving one takes the same permission as a custom
 * unit price: the signed-in user's role, never a flag in the body. Zero is always allowed.
 */
function resolveDiscountPercent(raw, canOverride = false, sku = '') {
    if (raw === null || raw === undefined || raw === '') return 0;
    const dec = toDecimal(raw);
    if (dec.lt(0) || dec.gt(100)) {
        const err = new Error(`Discount must be between 0 and 100 for product ${sku}.`);
        err.statusCode = 400;
        throw err;
    }
    const pct = dec.toDecimalPlaces(2).toNumber();
    if (pct > 0 && !canOverride) {
        const err = new Error(`A line discount is not permitted for your role (product ${sku}).`);
        err.statusCode = 403;
        throw err;
    }
    return pct;
}

function resolveUnitPrice(product, priceList = 'CASH', explicitPrice = null, canOverride = false) {
    if (explicitPrice !== null && explicitPrice !== undefined) {
        if (!canOverride) {
            const err = new Error(`Custom unitPrice is not permitted for product ${product.sku}. Price must come from price list "${priceList}".`);
            err.statusCode = 403;
            throw err;
        }
        const dec = toDecimal(explicitPrice);
        if (dec.lt(0)) {
            const err = new Error(`Unit price cannot be negative for product ${product.sku}.`);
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

function computeInvoiceStatus(totals, remainingAmount, isCancelled = false) {
    if (isCancelled) return 'CANCELLED';

    const remUsd = toDecimal(remainingAmount.usd);
    const remKz = toDecimal(remainingAmount.kz);
    const totUsd = toDecimal(totals.usd);
    const totKz = toDecimal(totals.kz);

    if (remUsd.lte(0) && remKz.lte(0)) {
        return 'PAID';
    }

    const paidUsd = totUsd.minus(remUsd);
    const paidKz = totKz.minus(remKz);

    if (paidUsd.gt(0) || paidKz.gt(0)) {
        return 'PARTIAL';
    }

    return 'UNPAID';
}

async function applyPaymentToInvoice({
    invoice,
    customer,
    paymentInput,
    performedBy,
    date,
    session,
}) {
    const {
        cashboxId,
        amount,
        currency: rawPaymentCurrency,
        targetCurrency: rawTargetCurrency,
        exchangeRate: rawRate,
        notes = '',
    } = paymentInput;

    if (!cashboxId) {
        const err = new Error('cashboxId is required for a payment.');
        err.statusCode = 400;
        throw err;
    }

    const amtDec = toDecimal(amount);
    if (amtDec.lte(0)) {
        const err = new Error('Payment amount must be greater than zero.');
        err.statusCode = 400;
        throw err;
    }

    const cashbox = await Cashbox.findById(cashboxId).session(session);
    if (!cashbox) {
        const err = new Error('Payment cashbox not found.');
        err.statusCode = 404;
        throw err;
    }

    assertValidCurrency(cashbox.currency, 'cashbox currency');
    const paymentCurrency = normalizeCurrency(rawPaymentCurrency || cashbox.currency);
    assertValidCurrency(paymentCurrency, 'payment currency');

    const invoiceCurrency = normalizeCurrency(rawTargetCurrency || paymentCurrency);
    assertValidCurrency(invoiceCurrency, 'invoice currency');

    assertNoConversion(paymentCurrency, cashbox.currency, 'an invoice payment');
    assertNoConversion(paymentCurrency, invoiceCurrency, 'an invoice payment');

    const invKey = invoiceCurrency === 'USD' ? 'usd' : 'kz';
    const remForCurr = toDecimal(invoice.remainingAmount[invKey]);
    if (remForCurr.lte(0)) {
        const err = new Error(`Invoice already has zero remaining balance in ${invoiceCurrency}.`);
        err.statusCode = 400;
        throw err;
    }

    const { convertedAmount: settledRounded, rateUsed: settledRate } = convertWithManualRate(
        amtDec,
        paymentCurrency,
        invoiceCurrency,
        rawRate,
        2
    );

    if (toDecimal(settledRounded).gt(remForCurr)) {
        const err = new Error(
            `Payment settled amount (${settledRounded} ${invoiceCurrency}) exceeds remaining invoice balance (${remForCurr.toNumber()} ${invoiceCurrency}).`
        );
        err.statusCode = 400;
        throw err;
    }

    const { convertedAmount: cashboxAmountRounded, rateUsed: cashboxRate } = convertWithManualRate(
        amtDec,
        paymentCurrency,
        cashbox.currency,
        rawRate,
        2
    );

    const effectiveRate = paymentCurrency !== invoiceCurrency ? settledRate : cashboxRate;
    const paymentNumber = await getNextSequence('PAYMENT', 'PAY', session);

    await recordCashMovement(
        {
            cashboxId: cashbox._id,
            direction: 'IN',
            amount: cashboxAmountRounded,
            currency: cashbox.currency,
            category: 'INVOICE_PAYMENT',
            referenceType: 'INVOICE',
            referenceId: invoice._id,
            referenceNumber: invoice.number,
            description: notes || `Payment ${paymentNumber} for invoice ${invoice.number}`,
            reason: `Payment ${paymentNumber}`,
            performedBy,
            date,
        },
        session
    );

    const [payment] = await Payment.create(
        [
            {
                number: paymentNumber,
                invoiceId: invoice._id,
                customerId: customer ? customer._id : null,
                cashboxId: cashbox._id,
                invoiceCurrency,
                cashboxCurrency: cashbox.currency,
                originalAmount: amtDec.toDecimalPlaces(2).toNumber(),
                paymentCurrency,
                exchangeRate: effectiveRate,
                settledAmount: settledRounded,
                cashboxAmount: cashboxAmountRounded,
                date,
                notes,
                createdBy: performedBy,
            },
        ],
        { session }
    );

    invoice.paidAmount[invKey] = addMoney(invoice.paidAmount[invKey], settledRounded, 2);
    invoice.remainingAmount[invKey] = subMoney(invoice.remainingAmount[invKey], settledRounded, 2);

    if (customer) {
        customer.balances[invKey] = subMoney(customer.balances[invKey], settledRounded, 2);
    }

    return payment;
}

// The amount a cashier was handed, as { usd, kz }. Null when the sale was not paid with change.
function normalizeReceived(v) {
    if (v === null || v === undefined) return null;
    const usd = Number(v.usd || 0);
    const kz = Number(v.kz || 0);
    if (!Number.isFinite(usd) || !Number.isFinite(kz) || usd < 0 || kz < 0) {
        throw httpErr(400, 'amountReceived must be a non-negative number per currency.');
    }
    if (usd === 0 && kz === 0) return null;
    return { usd, kz };
}

async function createInvoice({
    customerId = null,
    isWalkIn = false,
    amountReceived = null,
    type = 'CASH',
    priceList = null,
    items = [],
    payments = [],
    notes = '',
    performedBy = null,
    date = new Date(),
    dueDate = null,
    userRole = null,
    warehouseId = null,
}) {
    if (!Array.isArray(items) || items.length === 0) {
        const err = new Error('Invoice must contain at least one item.');
        err.statusCode = 400;
        throw err;
    }

    const isAnonymousWalkIn = !customerId;
    if (isAnonymousWalkIn && String(type).toUpperCase() === 'CREDIT') {
        const err = new Error('CREDIT invoices are not allowed for walk-in (unregistered) customers.');
        err.statusCode = 400;
        throw err;
    }

    const canOverride = canOverridePrice(userRole);

    return runInTransaction(async (session) => {
        const sellFrom = await resolveWarehouse(warehouseId, session);
        let customer = null;
        if (customerId) {
            customer = await Customer.findById(customerId).session(session);
            if (!customer) {
                const err = new Error('Customer not found.');
                err.statusCode = 404;
                throw err;
            }
            if (!customer.isActive) {
                const err = new Error(`Customer "${customer.name}" is inactive.`);
                err.statusCode = 400;
                throw err;
            }
        }

        const effectivePriceList =
            priceList ||
            (customer?.type) ||
            (type === 'WHOLESALE' ? 'WHOLESALE' : type === 'CREDIT' ? 'CREDIT' : 'CASH');

        const invoiceNumber = await getNextSequence('INVOICE', 'INV', session);

        let totalsUsd = toDecimal(0);
        let totalsKz = toDecimal(0);
        const currenciesSeen = new Set();
        const preparedItems = [];

        for (const rawItem of items) {
            const qtyDec = toDecimal(rawItem.quantity);
            if (qtyDec.lte(0)) {
                const err = new Error('Item quantity must be greater than zero.');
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
                    `invoice item (${product.sku})`
                );
            }

            const unitPrice = resolveUnitPrice(product, effectivePriceList, rawItem.unitPrice, canOverride);
            const cleanQty = qtyDec.toDecimalPlaces(6).toNumber();
            const discountPercent = resolveDiscountPercent(rawItem.discountPercent, canOverride, product.sku);
            // The line total is what the customer pays for the line: the price after its own discount.
            const lineTotal = discountPercent
                ? toDecimal(mulMoney(cleanQty, unitPrice, 2)).times(toDecimal(100 - discountPercent)).div(100).toDecimalPlaces(2).toNumber()
                : mulMoney(cleanQty, unitPrice, 2);

            const stockRes = await deductStock(
                {
                    productId: product._id,
                    quantity: cleanQty,
                    unitCost: product.cost,
                    currency: product.currency,
                    stockBucket: 'AVAILABLE',
                    referenceType: 'INVOICE',
                    referenceNumber: invoiceNumber,
                    reason: `Invoice ${invoiceNumber}`,
                    warehouseId: sellFrom.id,
                    performedBy,
                    date,
                },
                session
            );

            if (product.currency === 'USD') {
                totalsUsd = totalsUsd.plus(lineTotal);
            } else {
                totalsKz = totalsKz.plus(lineTotal);
            }
            currenciesSeen.add(product.currency);

            preparedItems.push({
                productId: product._id,
                skuSnapshot: product.sku,
                nameSnapshot: product.name,
                quantity: cleanQty,
                unitPrice,
                discountPercent,
                currency: product.currency,
                lineTotal,
                unitCostSnapshot: stockRes.stockMove.unitCost,
            });
        }

        const finalTotals = {
            usd: totalsUsd.toDecimalPlaces(2).toNumber(),
            kz: totalsKz.toDecimalPlaces(2).toNumber(),
        };

        const resolvedType =
            currenciesSeen.size > 1
                ? 'MIXED'
                : ['CASH', 'CREDIT', 'WHOLESALE', 'MIXED'].includes(type)
                    ? type
                    : 'CASH';

        // A cash sale paid with change: the customer hands over more than the total, the cashbox takes the total and
        // the difference goes back to them. One currency only, never converted, and it has to cover the total.
        const received = normalizeReceived(amountReceived);
        let change = { usd: 0, kz: 0 };
        let paymentsToApply = payments;
        if (received) {
            const cur = received.usd > 0 ? 'usd' : 'kz';
            const other = cur === 'usd' ? 'kz' : 'usd';
            const name = cur === 'usd' ? 'USD' : 'Kz';
            if (received[other] > 0) throw httpErr(400, 'Enter the amount received in one currency only; nothing is converted.');
            if (toDecimal(finalTotals[cur]).isZero()) {
                throw httpErr(400, `The invoice is not in ${name}; the amount received must be in the invoice's currency.`);
            }
            if (toDecimal(received[cur]).lt(toDecimal(finalTotals[cur]))) {
                throw httpErr(400, `The amount received (${received[cur]} ${name}) is less than the total (${finalTotals[cur]} ${name}).`);
            }
            if (!Array.isArray(payments) || payments.length !== 1) {
                throw httpErr(400, 'A cash sale with an amount received takes one payment into one cashbox.');
            }
            change[cur] = Number((received[cur] - Number(finalTotals[cur])).toFixed(2));
            paymentsToApply = [{ ...payments[0], amount: Number(finalTotals[cur]) }];
        }

        const trackCustomerDebt = Boolean(customer) && !isWalkIn;

        const invoice = new Invoice({
            number: invoiceNumber,
            customerId: customer ? customer._id : null,
            customerNameSnapshot: customer ? customer.name : 'Walk-in Customer',
            type: resolvedType,
            date,
            dueDate: dueDate || null,
            totals: finalTotals,
            paidAmount: { usd: 0, kz: 0 },
            remainingAmount: { usd: finalTotals.usd, kz: finalTotals.kz },
            amountReceived: received || { usd: 0, kz: 0 },
            change,
            status: 'UNPAID',
            warehouseId: sellFrom.id,
            notes,
            createdBy: performedBy,
        });

        await invoice.save({ session });

        const createdItems = await InvoiceItem.create(
            preparedItems.map((item) => ({
                ...item,
                invoiceId: invoice._id,
            })),
            { session, ordered: true }
        );

        if (trackCustomerDebt) {
            customer.balances.usd = addMoney(customer.balances.usd, finalTotals.usd, 2);
            customer.balances.kz = addMoney(customer.balances.kz, finalTotals.kz, 2);

            if (customer.creditLimits?.usd !== null && customer.creditLimits?.usd !== undefined) {
                if (toDecimal(customer.balances.usd).gt(customer.creditLimits.usd)) {
                    const err = new Error(
                        `Customer USD balance (${customer.balances.usd}) exceeds credit limit (${customer.creditLimits.usd}).`
                    );
                    err.statusCode = 400;
                    throw err;
                }
            }
            if (customer.creditLimits?.kz !== null && customer.creditLimits?.kz !== undefined) {
                if (toDecimal(customer.balances.kz).gt(customer.creditLimits.kz)) {
                    const err = new Error(
                        `Customer Kz balance (${customer.balances.kz}) exceeds credit limit (${customer.creditLimits.kz}).`
                    );
                    err.statusCode = 400;
                    throw err;
                }
            }
        }

        const createdPayments = [];
        for (const pmt of paymentsToApply) {
            const createdPmt = await applyPaymentToInvoice({
                invoice,
                customer: trackCustomerDebt ? customer : null,
                paymentInput: pmt,
                performedBy,
                date,
                session,
            });
            createdPayments.push(createdPmt);
        }

        invoice.status = computeInvoiceStatus(invoice.totals, invoice.remainingAmount, false);

        if (isAnonymousWalkIn || isWalkIn) {
            const remUsd = toDecimal(invoice.remainingAmount.usd);
            const remKz = toDecimal(invoice.remainingAmount.kz);
            if (!remUsd.isZero() || !remKz.isZero() || invoice.status !== 'PAID') {
                const err = new Error(
                    'Walk-in sales must be paid in full into a receiving cashbox at the time of sale.'
                );
                err.statusCode = 400;
                throw err;
            }
        }

        await invoice.save({ session });

        if (trackCustomerDebt && customer) {
            await customer.save({ session });
        }

        await logAudit(
            {
                entityType: 'Invoice',
                entityId: invoice._id,
                entityNumber: invoice.number,
                action: 'CREATE',
                reason: notes || `Created invoice ${invoice.number} (${invoice.type})`,
                before: null,
                party: customer ? customer.name : '',
                after: {
                    number: invoice.number,
                    type: invoice.type,
                    totals: invoice.totals,
                    amountReceived: invoice.amountReceived,
                    change: invoice.change,
                    paidAmount: invoice.paidAmount,
                    remainingAmount: invoice.remainingAmount,
                    status: invoice.status,
                    itemsCount: createdItems.length,
                    paymentsCount: createdPayments.length,
                },
                performedBy,
                timestamp: date,
            },
            session
        );

        return {
            invoice,
            items: createdItems,
            payments: createdPayments,
            customer,
        };
    });
}

function httpErr(statusCode, message) {
    const err = new Error(message);
    err.statusCode = statusCode;
    return err;
}

/**
 * Cancels a posted invoice (Figma: "Cancel invoice").
 * Puts the stock back, takes the invoice off the customer's balance, and pays
 * back every payment out of the same cashbox it came into. All or nothing.
 * Refused when part of the paid amount is not explained by the invoice's own
 * payments (for example a collection allocated to it): cancel those first.
 */
async function cancelInvoice({ invoiceId, reason = '', performedBy = null, date = new Date() }) {
    return runInTransaction(async (session) => {
        const inv = await Invoice.findById(invoiceId).session(session);
        if (!inv) throw httpErr(404, 'Invoice not found.');
        if (inv.status === 'CANCELLED') throw httpErr(400, `Invoice ${inv.number} is already cancelled.`);

        const ReturnInvoice = require('../returns/returnInvoice');
        const returned = await ReturnInvoice.countDocuments({ invoiceId: inv._id, status: { $ne: 'CANCELLED' } }).session(session);
        if (returned > 0) {
            throw httpErr(400, `Invoice ${inv.number} already has returns, so it cannot be cancelled.`);
        }

        const note = String(reason || '').trim() || `Cancelled invoice ${inv.number}`;
        const before = { status: inv.status, paidAmount: inv.paidAmount, remainingAmount: inv.remainingAmount };

        const pays = await Payment.find({ invoiceId: inv._id }).session(session);
        if (pays.some((p) => p.collectionId)) {
            throw httpErr(400, `Invoice ${inv.number} was paid through a customer collection. Cancel that collection first.`);
        }
        const settled = { usd: toDecimal(0), kz: toDecimal(0) };
        for (const p of pays) {
            const k = p.invoiceCurrency === 'USD' ? 'usd' : 'kz';
            settled[k] = settled[k].plus(p.settledAmount);
        }
        if (!settled.usd.eq(toDecimal(inv.paidAmount.usd)) || !settled.kz.eq(toDecimal(inv.paidAmount.kz))) {
            throw httpErr(400, `Invoice ${inv.number} has paid amounts that are not from its own payments (for example a collection). Cancel those first.`);
        }

        // 1. Pay each payment back out of the cashbox it went into.
        for (const p of pays) {
            await recordCashMovement({
                cashboxId: p.cashboxId,
                direction: 'OUT',
                amount: p.cashboxAmount,
                currency: p.cashboxCurrency,
                category: 'REVERSAL',
                referenceType: 'INVOICE',
                referenceId: inv._id,
                referenceNumber: inv.number,
                description: `${note} (payment ${p.number} paid back)`,
                reason: note,
                performedBy,
                date,
            }, session);
        }

        // 2. Put the stock back.
        const items = await InvoiceItem.find({ invoiceId: inv._id }).session(session);
        for (const it of items) {
            await receiveStock({
                productId: it.productId,
                quantity: it.quantity,
                unitCost: it.unitCostSnapshot || 0,
                currency: it.currency,
                stockBucket: 'AVAILABLE',
                referenceType: 'ADJUSTMENT',
                referenceNumber: inv.number,
                reason: `${note} (invoice ${inv.number} cancelled)`,
                warehouseId: inv.warehouseId || null,
                allowInactiveWarehouse: true,
                performedBy,
                date,
            }, session);
        }

        // 3. Take the unpaid part off the customer's balance (payments already did their part).
        if (inv.customerId) {
            const cust = await Customer.findById(inv.customerId).session(session);
            if (cust) {
                cust.balances.usd = subMoney(cust.balances.usd, inv.remainingAmount.usd, 2);
                cust.balances.kz = subMoney(cust.balances.kz, inv.remainingAmount.kz, 2);
                // Money the customer paid on account (collections) can now exceed what they owe:
                // keep it as customer credit instead of a negative balance.
                for (const k of ['usd', 'kz']) {
                    if (toDecimal(cust.balances[k]).lt(0)) {
                        const excess = toDecimal(cust.balances[k]).abs().toDecimalPlaces(2).toNumber();
                        cust.creditBalances[k] = addMoney(cust.creditBalances[k], excess, 2);
                        cust.balances[k] = 0;
                    }
                }
                await cust.save({ session });
            }
        }

        inv.status = 'CANCELLED';
        inv.cancelReason = note;
        inv.cancelledAt = date;
        inv.remainingAmount = { usd: 0, kz: 0 };
        await inv.save({ session });

        await logAudit({
            entityType: 'Invoice', entityId: inv._id, entityNumber: inv.number,
            action: 'CANCEL', reason: note,
            before, after: { status: 'CANCELLED', refundedPayments: pays.length },
            performedBy, timestamp: date,
        }, session);

        return { invoice: inv };
    });
}

module.exports = {
    cancelInvoice,
    createInvoice,
    applyPaymentToInvoice,
    convertWithManualRate,
};