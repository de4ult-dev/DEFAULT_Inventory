// Money side of a product exchange: the price difference agreed with the customer.
// It is typed by the user (never computed, never converted), in ONE currency, and it takes effect
// only when the exchange is completed. Cancelling a completed exchange reverses it.
//   mode      NONE | CASH | CUSTOMER_BALANCE
//   direction CUSTOMER_PAYS (customer owes us the difference) | WE_PAY (we owe the customer)
//   CASH             a cashbox in the same currency; money moves now (in or out)
//   CUSTOMER_BALANCE no cash; customer debt goes up, or (we pay) debt goes down first and any rest becomes credit
const Cashbox = require('../treasury/cashbox');
const Customer = require('../customers/customer');
const { recordCashMovement } = require('../treasury/treasury.service');
const { addMoney, subMoney, toDecimal } = require('../../shared/utils/money');
const mongoose = require('mongoose');

const httpError = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const keyOf = (c) => (c === 'USD' ? 'usd' : 'kz');

// Checks the input and returns the plan to store, or null when there is no money side.
function cleanSettlement(s, { customerId = null } = {}) {
  if (s === undefined || s === null) return null;
  const mode = String(s.mode || 'NONE').toUpperCase();
  if (mode === 'NONE') return null;
  if (!['CASH', 'CUSTOMER_BALANCE'].includes(mode)) throw httpError(400, 'settlement.mode must be NONE, CASH or CUSTOMER_BALANCE.');
  const direction = String(s.direction || '').toUpperCase();
  if (!['CUSTOMER_PAYS', 'WE_PAY'].includes(direction)) throw httpError(400, 'settlement.direction must be CUSTOMER_PAYS or WE_PAY.');
  const amount = toDecimal(s.amount);
  if (!amount.gt(0)) throw httpError(400, 'settlement.amount must be greater than zero.');
  const cur = String(s.currency || '').trim().toUpperCase();
  const currency = cur === 'USD' ? 'USD' : cur === 'KZ' ? 'Kz' : null;
  if (!currency) throw httpError(400, 'settlement.currency must be USD or Kz.');
  if (s.exchangeRate !== undefined && s.exchangeRate !== null) throw httpError(400, 'An exchange rate is not allowed on the settlement.');
  if (mode === 'CUSTOMER_BALANCE' && !customerId) throw httpError(400, 'Adding to the customer balance needs a customer on the exchange.');
  let cashboxId = null;
  if (mode === 'CASH') {
    if (!s.cashboxId || !mongoose.Types.ObjectId.isValid(s.cashboxId)) throw httpError(400, 'settlement.cashboxId is required for a cash settlement.');
    cashboxId = s.cashboxId;
  }
  return { mode, direction, amount: amount.toDecimalPlaces(2).toNumber(), currency, cashboxId, applied: false };
}

async function applySettlement(doc, session, { performedBy = null, date = new Date() } = {}) {
  const s = doc.settlement;
  if (!s || !s.mode || s.mode === 'NONE' || s.applied) return;
  const note = `Exchange ${doc.number} settlement`;
  const key = keyOf(s.currency);
  if (s.mode === 'CASH') {
    const box = await Cashbox.findById(s.cashboxId).session(session);
    if (!box) throw httpError(404, 'Settlement cashbox not found.');
    if (box.isActive === false) throw httpError(400, `Cashbox "${box.name}" is inactive.`);
    if (box.currency !== s.currency) throw httpError(400, `Cashbox "${box.name}" is in ${box.currency}; the settlement is in ${s.currency}. No conversion.`);
    await recordCashMovement({
      cashboxId: box._id, direction: s.direction === 'CUSTOMER_PAYS' ? 'IN' : 'OUT', amount: s.amount, currency: s.currency,
      category: 'EXCHANGE_SETTLEMENT', referenceType: 'EXCHANGE', referenceId: doc._id, referenceNumber: doc.number,
      description: note, reason: note, performedBy, date,
    }, session);
    s.cashboxNameSnapshot = box.name;
  } else {
    const cust = await Customer.findById(doc.customerId).session(session);
    if (!cust) throw httpError(404, 'Customer not found.');
    if (s.direction === 'CUSTOMER_PAYS') {
      cust.balances[key] = addMoney(cust.balances[key] || 0, s.amount, 2);
      s.appliedDebt = s.amount; s.appliedCredit = 0;
    } else {
      const debt = toDecimal(cust.balances[key] || 0);
      const toDebt = debt.gt(s.amount) ? toDecimal(s.amount) : debt;
      const toCredit = toDecimal(s.amount).minus(toDebt).toDecimalPlaces(2);
      if (toDebt.gt(0)) cust.balances[key] = subMoney(debt, toDebt.toNumber(), 2);
      if (toCredit.gt(0)) cust.creditBalances[key] = addMoney(cust.creditBalances[key] || 0, toCredit.toNumber(), 2);
      s.appliedDebt = toDebt.toNumber(); s.appliedCredit = toCredit.toNumber();
    }
    await cust.save({ session });
  }
  s.applied = true;
  doc.markModified('settlement');
  await doc.save({ session });
}

async function reverseSettlement(doc, session, { performedBy = null, date = new Date(), reason = '' } = {}) {
  const s = doc.settlement;
  if (!s || !s.applied) return;
  const note = reason || `Cancelled exchange ${doc.number}`;
  const key = keyOf(s.currency);
  if (s.mode === 'CASH') {
    await recordCashMovement({
      cashboxId: s.cashboxId, direction: s.direction === 'CUSTOMER_PAYS' ? 'OUT' : 'IN', amount: s.amount, currency: s.currency,
      category: 'REVERSAL', referenceType: 'EXCHANGE', referenceId: doc._id, referenceNumber: doc.number,
      description: note, reason: note, performedBy, date,
    }, session);
  } else {
    const cust = await Customer.findById(doc.customerId).session(session);
    if (!cust) throw httpError(404, 'Customer not found.');
    if (s.direction === 'CUSTOMER_PAYS') {
      // The debt it created comes off; if the customer already paid part of it, that part is credit now.
      const debt = toDecimal(cust.balances[key] || 0);
      const off = debt.gt(s.amount) ? toDecimal(s.amount) : debt;
      const rest = toDecimal(s.amount).minus(off).toDecimalPlaces(2);
      if (off.gt(0)) cust.balances[key] = subMoney(debt, off.toNumber(), 2);
      if (rest.gt(0)) cust.creditBalances[key] = addMoney(cust.creditBalances[key] || 0, rest.toNumber(), 2);
    } else {
      // Credit it created comes off first; whatever is no longer there becomes debt again.
      let fromCredit = toDecimal(s.appliedCredit || 0);
      const have = toDecimal(cust.creditBalances[key] || 0);
      const take = have.lt(fromCredit) ? have : fromCredit;
      if (take.gt(0)) cust.creditBalances[key] = subMoney(have, take.toNumber(), 2);
      const debtBack = toDecimal(s.appliedDebt || 0).plus(fromCredit.minus(take)).toDecimalPlaces(2);
      if (debtBack.gt(0)) cust.balances[key] = addMoney(cust.balances[key] || 0, debtBack.toNumber(), 2);
    }
    await cust.save({ session });
  }
  s.applied = false;
  s.reversed = true;
  doc.markModified('settlement');
  await doc.save({ session });
}

module.exports = { cleanSettlement, applySettlement, reverseSettlement };
