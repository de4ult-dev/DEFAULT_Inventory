const OpeningBalance = require('./openingBalance');
const Customer = require('../customers/customer');
const Supplier = require('../suppliers/supplier');
const Cashbox = require('../treasury/cashbox');
const Invoice = require('../invoices/invoice');
const Collection = require('../collections/collection');
const ReturnInvoice = require('../returns/returnInvoice');
const ProductExchange = require('../exchanges/productExchange');
const PurchaseOrder = require('../purchasing/purchaseOrder');
const Container = require('../container/containers');
const SupplierPayment = require('../supplier-payments/supplierPayment');
const CashMove = require('../treasury/cashMove');
const { recordCashMovement } = require('../treasury/treasury.service');
const { runInTransaction } = require('../../shared/utils/transaction');
const { addMoney, subMoney, toDecimal } = require('../../shared/utils/money');
const { assertValidCurrency } = require('../../shared/utils/guards');
const { getNextSequence } = require('../../shared/services/sequence.service');
const { logAudit } = require('../../shared/services/audit.service');

const httpErr = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const key = (currency) => (currency === 'USD' ? 'usd' : 'kz');
const DIRECTIONS = { CUSTOMER: ['DEBIT', 'CREDIT'], SUPPLIER: ['PAYABLE'], CASHBOX: ['IN'] };

// The opening balance is only allowed while the party has no real movement at all.
// Once anything has happened, the starting point is locked.
async function hasMovements(kind, partyId, session) {
  const q = (Model, field = 'customerId') => Model.exists({ [field]: partyId }).session(session);
  if (kind === 'CUSTOMER') {
    const found = await Promise.all([q(Invoice), q(Collection), q(ReturnInvoice), q(ProductExchange)]);
    return found.some(Boolean);
  }
  if (kind === 'SUPPLIER') {
    const found = await Promise.all([q(PurchaseOrder, 'supplierId'), q(Container, 'supplierId'), q(SupplierPayment, 'supplierId')]);
    return found.some(Boolean);
  }
  // Cashbox: anything other than opening entries counts.
  return !!(await CashMove.exists({ cashboxId: partyId, referenceType: { $ne: 'OPENING' } }).session(session));
}

async function loadParty(kind, partyId, session) {
  const Model = kind === 'CUSTOMER' ? Customer : kind === 'SUPPLIER' ? Supplier : Cashbox;
  const party = await Model.findById(partyId).session(session);
  if (!party) throw httpErr(404, `${kind.charAt(0)}${kind.slice(1).toLowerCase()} not found.`);
  return party;
}

async function createOpeningBalance({ kind, partyId, currency, amount, direction, date = new Date(), notes = '', performedBy = null }) {
  if (!DIRECTIONS[kind]) throw httpErr(400, 'kind must be CUSTOMER, SUPPLIER or CASHBOX.');
  const cur = assertValidCurrency(currency, 'currency');
  const amt = toDecimal(amount);
  if (amt.lte(0)) throw httpErr(400, 'Amount must be greater than zero.');
  const dir = String(direction || DIRECTIONS[kind][0]).toUpperCase();
  if (!DIRECTIONS[kind].includes(dir)) throw httpErr(400, `direction for ${kind} must be one of ${DIRECTIONS[kind].join(', ')}.`);
  const clean = amt.toDecimalPlaces(2).toNumber();

  return runInTransaction(async (session) => {
    const party = await loadParty(kind, partyId, session);
    if (kind === 'CASHBOX') {
      if (party.currency !== cur) throw httpErr(400, `Cashbox "${party.name}" is in ${party.currency}; an opening balance cannot be in ${cur}.`);
      if (toDecimal(party.balance).gt(0)) throw httpErr(409, `Cashbox "${party.name}" already holds money, so it already has a starting balance.`);
    }
    if (await hasMovements(kind, party._id, session)) {
      throw httpErr(409, `${party.name} already has movements, so an opening balance can no longer be set.`);
    }
    const dup = await OpeningBalance.exists({ kind, partyId: party._id, currency: cur, status: 'POSTED' }).session(session);
    if (dup) throw httpErr(409, `${party.name} already has an opening balance in ${cur}. Cancel it first to change it.`);

    const number = await getNextSequence('OPENING_BALANCE', 'OB', session);
    const [doc] = await OpeningBalance.create([{
      number, kind, partyId: party._id, partyName: party.name, currency: cur, direction: dir, amount: clean,
      date, notes, createdBy: performedBy,
    }], { session });

    const k = key(cur);
    if (kind === 'CUSTOMER') {
      if (dir === 'DEBIT') party.balances[k] = addMoney(party.balances[k], clean, 2);
      else party.creditBalances[k] = addMoney(party.creditBalances[k], clean, 2);
      await party.save({ session });
    } else if (kind === 'SUPPLIER') {
      party.balances[k] = addMoney(party.balances[k], clean, 2);
      await party.save({ session });
    } else {
      await recordCashMovement({
        cashboxId: party._id, direction: 'IN', amount: clean, currency: cur,
        category: 'OPENING_BALANCE', referenceType: 'OPENING', referenceId: doc._id, referenceNumber: number,
        description: `Opening balance ${number}`, reason: notes || 'Opening balance', performedBy, date,
      }, session);
    }

    await logAudit({
      entityType: 'OpeningBalance', entityId: doc._id, entityNumber: number, action: 'CREATE',
      reason: notes || `Opening balance for ${party.name}`, before: null,
      after: { kind, party: party.name, currency: cur, direction: dir, amount: clean },
      performedBy, timestamp: date,
    }, session);
    return doc;
  });
}

// Only while nothing else has happened to the party, and never if it would make a balance negative.
async function cancelOpeningBalance({ id, reason = '', performedBy = null, date = new Date() }) {
  return runInTransaction(async (session) => {
    const doc = await OpeningBalance.findById(id).session(session);
    if (!doc) throw httpErr(404, 'Opening balance not found.');
    if (doc.status === 'CANCELLED') throw httpErr(400, `Opening balance ${doc.number} is already cancelled.`);
    const party = await loadParty(doc.kind, doc.partyId, session);
    if (await hasMovements(doc.kind, party._id, session)) {
      throw httpErr(409, `${party.name} already has movements, so the opening balance is locked.`);
    }
    const note = String(reason || '').trim() || `Cancelled opening balance ${doc.number}`;
    const k = key(doc.currency);
    if (doc.kind === 'CUSTOMER') {
      if (doc.direction === 'DEBIT') {
        if (toDecimal(party.balances[k]).lt(doc.amount)) throw httpErr(409, 'The customer balance changed since this opening balance; it cannot be cancelled.');
        party.balances[k] = subMoney(party.balances[k], doc.amount, 2);
      } else {
        if (toDecimal(party.creditBalances[k]).lt(doc.amount)) throw httpErr(409, 'The customer credit changed since this opening balance; it cannot be cancelled.');
        party.creditBalances[k] = subMoney(party.creditBalances[k], doc.amount, 2);
      }
      await party.save({ session });
    } else if (doc.kind === 'SUPPLIER') {
      if (toDecimal(party.balances[k]).lt(doc.amount)) throw httpErr(409, 'The supplier balance changed since this opening balance; it cannot be cancelled.');
      party.balances[k] = subMoney(party.balances[k], doc.amount, 2);
      await party.save({ session });
    } else {
      await recordCashMovement({
        cashboxId: party._id, direction: 'OUT', amount: doc.amount, currency: doc.currency,
        category: 'REVERSAL', referenceType: 'OPENING', referenceId: doc._id, referenceNumber: doc.number,
        description: note, reason: note, performedBy, date,
      }, session);
    }
    doc.status = 'CANCELLED';
    doc.cancelReason = note;
    doc.cancelledAt = date;
    await doc.save({ session });
    await logAudit({
      entityType: 'OpeningBalance', entityId: doc._id, entityNumber: doc.number, action: 'CANCEL', reason: note,
      before: { status: 'POSTED' }, after: { status: 'CANCELLED' }, performedBy, timestamp: date,
    }, session);
    return doc;
  });
}

module.exports = { createOpeningBalance, cancelOpeningBalance, hasMovements };
