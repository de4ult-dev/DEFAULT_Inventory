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
 * supplier's balance in THAT currency. There is no exchange rate.
 * Paying more than is owed is only accepted with confirmOverpay: the extra becomes an advance
 * (creditBalances) in the same currency, which can be applied to later purchases (applySupplierCredit).
 */
async function createSupplierPayment({ supplierId, cashboxId, amount, notes = '', date = new Date(), performedBy = null, confirmOverpay = false }) {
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
    const owedPos = owed.gt(0) ? owed : toDecimal(0);
    const excess = amt.gt(owedPos) ? amt.minus(owedPos).toDecimalPlaces(2) : toDecimal(0);
    if (excess.gt(0) && !confirmOverpay) {
      if (owed.lte(0)) throw bad(`${supplier.name} has no ${currency} balance to pay. Send confirmOverpay: true to record it as an advance of ${clean} ${currency}.`);
      throw bad(`Payment (${clean} ${currency}) is more than the ${currency} balance owed to ${supplier.name} (${owed.toNumber()} ${currency}). Send confirmOverpay: true to keep the extra ${excess.toNumber()} ${currency} as an advance.`);
    }
    const creditPart = excess.toNumber();
    const owedPart = amt.minus(excess).toDecimalPlaces(2).toNumber();

    const number = await getNextSequence('SUPPLIER_PAYMENT', 'SPAY', session);
    const [doc] = await SupplierPayment.create([{
      number, supplierId: supplier._id, supplierNameSnapshot: supplier.name,
      cashboxId: cashbox._id, cashboxNameSnapshot: cashbox.name,
      currency, amount: clean, creditAmount: creditPart, date, notes, createdBy: performedBy,
    }], { session });

    await recordCashMovement({
      cashboxId: cashbox._id, direction: 'OUT', amount: clean, currency,
      category: 'SUPPLIER_PAYMENT', referenceType: 'SUPPLIER', referenceId: supplier._id, referenceNumber: number,
      description: notes || `Payment to ${supplier.name}`, reason: notes || `Supplier payment ${number}`,
      performedBy, date,
    }, session);

    supplier.balances[key] = subMoney(owed, owedPart, 2);
    if (creditPart > 0) {
      supplier.creditBalances = supplier.creditBalances || { usd: 0, kz: 0 };
      supplier.creditBalances[key] = addMoney(supplier.creditBalances[key] || 0, creditPart, 2);
    }
    await supplier.save({ session });

    await logAudit({
      entityType: 'SupplierPayment', entityId: doc._id, entityNumber: number, action: 'CREATE',
      reason: notes || `Paid ${supplier.name}`,
      before: { supplierBalance: { currency, amount: owed.toNumber() } },
      after: { supplierId: supplier._id, amount: clean, creditAmount: creditPart, currency, cashboxId: cashbox._id, supplierBalance: { currency, amount: supplier.balances[key] } },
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
    // The advance part of the payment has to still be there; if it was already applied to a purchase, it cannot be undone.
    const creditPart = p.creditAmount || 0;
    if (creditPart > 0) {
      const haveCredit = toDecimal((supplier.creditBalances && supplier.creditBalances[key]) || 0);
      if (haveCredit.lt(creditPart)) throw bad(`The advance from payment ${p.number} was already applied, so it cannot be cancelled.`, 409);
      supplier.creditBalances[key] = subMoney(haveCredit, creditPart, 2);
    }
    supplier.balances[key] = addMoney(prev, toDecimal(p.amount).minus(creditPart).toDecimalPlaces(2).toNumber(), 2);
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

/**
 * Uses the supplier's advance (credit) to reduce what we owe, same currency. No cash moves.
 * amount is optional: the most that both the credit and the debt allow.
 */
async function applySupplierCredit({ supplierId, currency, amount = null, performedBy = null, date = new Date() }) {
  const cur = currency === 'USD' ? 'USD' : currency === 'Kz' ? 'Kz' : null;
  if (!cur) throw bad('currency must be USD or Kz.');
  return runInTransaction(async (session) => {
    const supplier = await Supplier.findById(supplierId).session(session);
    if (!supplier) throw bad('Supplier not found.', 404);
    const key = balKey(cur);
    const credit = toDecimal((supplier.creditBalances && supplier.creditBalances[key]) || 0);
    const owed = toDecimal(supplier.balances[key] || 0);
    if (credit.lte(0)) throw bad(`${supplier.name} has no ${cur} advance to apply.`);
    if (owed.lte(0)) throw bad(`${supplier.name} has no ${cur} balance owed.`);
    const max = credit.lt(owed) ? credit : owed;
    const use = amount === null || amount === undefined || amount === '' ? max : toDecimal(amount);
    if (use.lte(0)) throw bad('Amount must be greater than zero.');
    if (use.gt(max)) throw bad(`At most ${max.toNumber()} ${cur} can be applied (advance ${credit.toNumber()}, owed ${owed.toNumber()}).`);
    const before = { owed: owed.toNumber(), credit: credit.toNumber() };
    supplier.balances[key] = subMoney(owed, use.toNumber(), 2);
    supplier.creditBalances[key] = subMoney(credit, use.toNumber(), 2);
    await supplier.save({ session });
    await logAudit({
      entityType: 'Supplier', entityId: supplier._id, entityNumber: supplier.name, action: 'APPLY_CREDIT',
      reason: `Applied ${use.toNumber()} ${cur} advance`, before,
      after: { owed: supplier.balances[key], credit: supplier.creditBalances[key], applied: use.toNumber(), currency: cur },
      performedBy, timestamp: date,
    }, session);
    return { supplier, applied: use.toDecimalPlaces(2).toNumber(), currency: cur };
  });
}

module.exports = { createSupplierPayment, cancelSupplierPayment, applySupplierCredit };
