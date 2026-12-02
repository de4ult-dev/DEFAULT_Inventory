const SupplierPayment = require('./supplierPayment');
const Supplier = require('../suppliers/supplier');
const Cashbox = require('../treasury/cashbox');
const { recordCashMovement } = require('../treasury/treasury.service');
const { runInTransaction } = require('../../shared/utils/transaction');
const { addMoney, subMoney, toDecimal } = require('../../shared/utils/money');
const { getNextSequence } = require('../../shared/services/sequence.service');
const { logAudit } = require('../../shared/services/audit.service');

const bad = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const balKey = (currency) => (currency === 'USD' ? 'usd' : 'kz');

/**
 * Pays a supplier from a cashbox. The payment is in the cashbox's currency and only reduces the
 * supplier's balance in THAT currency. There is no exchange rate. You cannot pay more than is owed.
 */
async function createSupplierPayment({ supplierId, cashboxId, amount, notes = '', date = new Date(), performedBy = null }) {
  const amt = toDecimal(amount);
  if (amt.lte(0)) throw bad('Amount must be greater than zero.');
  const clean = amt.toDecimalPlaces(2).toNumber();

  return runInTransaction(async (session) => {
    const supplier = await Supplier.findById(supplierId).session(session);
    if (!supplier) throw bad('Supplier not found.', 404);
    const cashbox = await Cashbox.findById(cashboxId).session(session);
    if (!cashbox) throw bad('Cashbox not found.', 404);
    if (!cashbox.isActive) throw bad(`Cashbox "${cashbox.name}" is inactive.`);

    const currency = cashbox.currency;
    const key = balKey(currency);
    const owed = toDecimal(supplier.balances[key] || 0);
    if (owed.lte(0)) throw bad(`${supplier.name} has no ${currency} balance to pay.`);
    if (amt.gt(owed)) {
      throw bad(`Payment (${clean} ${currency}) is more than the ${currency} balance owed to ${supplier.name} (${owed.toNumber()} ${currency}).`);
    }

    const number = await getNextSequence('SUPPLIER_PAYMENT', 'SPAY', session);
    const [doc] = await SupplierPayment.create([{
      number, supplierId: supplier._id, supplierNameSnapshot: supplier.name,
      cashboxId: cashbox._id, cashboxNameSnapshot: cashbox.name,
      currency, amount: clean, date, notes, createdBy: performedBy,
    }], { session });

    await recordCashMovement({
      cashboxId: cashbox._id, direction: 'OUT', amount: clean, currency,
      category: 'SUPPLIER_PAYMENT', referenceType: 'SUPPLIER', referenceId: supplier._id, referenceNumber: number,
      description: notes || `Payment to ${supplier.name}`, reason: notes || `Supplier payment ${number}`,
      performedBy, date,
    }, session);

    supplier.balances[key] = subMoney(owed, clean, 2);
    await supplier.save({ session });

    await logAudit({
      entityType: 'SupplierPayment', entityId: doc._id, entityNumber: number, action: 'CREATE',
      reason: notes || `Paid ${supplier.name}`,
      before: { supplierBalance: { currency, amount: owed.toNumber() } },
      after: { supplierId: supplier._id, amount: clean, currency, cashboxId: cashbox._id, supplierBalance: { currency, amount: supplier.balances[key] } },
      performedBy, timestamp: date,
    }, session);
    return { payment: doc, supplier };
  });
}

/** Cancels a payment: the money goes back into the cashbox and the supplier balance is owed again. */
async function cancelSupplierPayment({ paymentId, reason = '', performedBy = null, date = new Date() }) {
  return runInTransaction(async (session) => {
    const p = await SupplierPayment.findById(paymentId).session(session);
    if (!p) throw bad('Supplier payment not found.', 404);
    if (p.status === 'CANCELLED') throw bad(`Payment ${p.number} is already cancelled.`);
    const supplier = await Supplier.findById(p.supplierId).session(session);
    if (!supplier) throw bad('Supplier not found.', 404);

    const why = reason || `Cancelled supplier payment ${p.number}`;
    await recordCashMovement({
      cashboxId: p.cashboxId, direction: 'IN', amount: p.amount, currency: p.currency,
      category: 'REVERSAL', referenceType: 'SUPPLIER', referenceId: supplier._id, referenceNumber: p.number,
      description: why, reason: why, performedBy, date,
    }, session);

    const key = balKey(p.currency);
    const prev = supplier.balances[key] || 0;
    supplier.balances[key] = addMoney(prev, p.amount, 2);
    await supplier.save({ session });

    p.status = 'CANCELLED';
    p.cancelledAt = date;
    p.cancelledBy = performedBy;
    p.cancelReason = reason;
    await p.save({ session });

    await logAudit({
      entityType: 'SupplierPayment', entityId: p._id, entityNumber: p.number, action: 'CANCEL', reason: why,
      before: { status: 'POSTED', supplierBalance: { currency: p.currency, amount: prev } },
      after: { status: 'CANCELLED', supplierBalance: { currency: p.currency, amount: supplier.balances[key] } },
      performedBy, timestamp: date,
    }, session);
    return { payment: p, supplier };
  });
}

module.exports = { createSupplierPayment, cancelSupplierPayment };
