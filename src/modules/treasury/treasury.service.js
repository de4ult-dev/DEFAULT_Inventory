const Cashbox = require('./cashbox');
const CashMove = require('./cashMove');
const { runInTransaction } = require('../../shared/utils/transaction');
const { addMoney, subMoney, toDecimal } = require('../../shared/utils/money');
const {
  assertValidCurrency,
  assertSameCurrency,
  assertSufficientCash,
} = require('../../shared/utils/guards');
const { getNextSequence } = require('../../shared/services/sequence.service');
const { logAudit } = require('../../shared/services/audit.service');

/**
 * Records a single cash movement (IN or OUT) on a cashbox.
 * Can run inside an existing `session` (called by other services like Invoices/Expenses/Returns)
 * or open its own transaction when called standalone.
 */
async function recordCashMovement(
  {
    cashboxId,
    direction,
    amount,
    currency,
    category,
    referenceType,
    referenceId = null,
    referenceNumber = '',
    description = '',
    reason = '',
    performedBy = null,
    date = new Date(),
  },
  externalSession = null
) {
  if (!['IN', 'OUT'].includes(direction)) {
    const err = new Error(`Invalid cash movement direction: ${direction}`);
    err.statusCode = 400;
    throw err;
  }

  assertValidCurrency(currency, 'movement currency');

  const amtDec = toDecimal(amount);
  if (amtDec.lte(0)) {
    const err = new Error('Cash movement amount must be greater than zero.');
    err.statusCode = 400;
    throw err;
  }

  const cleanAmount = amtDec.toDecimalPlaces(2).toNumber();

  const execute = async (session) => {
    const cashbox = await Cashbox.findById(cashboxId).session(session);
    if (!cashbox) {
      const err = new Error('Cashbox not found.');
      err.statusCode = 404;
      throw err;
    }

    if (!cashbox.isActive) {
      const err = new Error(`Cashbox "${cashbox.name}" is inactive.`);
      err.statusCode = 400;
      throw err;
    }

    assertSameCurrency(cashbox.currency, currency, 'cash movement');

    const balanceBefore = toDecimal(cashbox.balance).toDecimalPlaces(2).toNumber();
    let balanceAfter;

    if (direction === 'OUT') {
      assertSufficientCash(balanceBefore, cleanAmount, cashbox.name, cashbox.currency);
      balanceAfter = subMoney(balanceBefore, cleanAmount, 2);
    } else {
      balanceAfter = addMoney(balanceBefore, cleanAmount, 2);
    }

    cashbox.balance = balanceAfter;
    await cashbox.save({ session });

    const [cashMove] = await CashMove.create(
      [
        {
          cashboxId: cashbox._id,
          direction,
          amount: cleanAmount,
          currency: cashbox.currency,
          balanceBefore,
          balanceAfter,
          category,
          referenceType,
          referenceId,
          referenceNumber,
          description,
          performedBy,
          date,
        },
      ],
      { session }
    );

    await logAudit(
      {
        entityType: 'CashMove',
        entityId: cashMove._id,
        entityNumber: referenceNumber || String(cashMove._id),
        action: direction === 'IN' ? 'CREATE' : 'POST',
        party: cashbox.name,
        reason: reason || description || `${direction} ${category}`,
        before: { cashboxId: cashbox._id, balance: balanceBefore },
        after: { cashboxId: cashbox._id, balance: balanceAfter, cashMoveId: cashMove._id },
        performedBy,
        timestamp: date,
      },
      session
    );

    return { cashbox, cashMove };
  };

  if (externalSession) {
    return execute(externalSession);
  }

  return runInTransaction(execute);
}

/**
 * A manual correction to a cashbox: counted cash that differs from the ledger, a bank charge, a
 * rounding fix. This is the one movement with no document behind it, so it always carries a
 * reason, its own ADJ number, and it is written to the audit log like every other money change.
 */
async function adjustCashbox({ cashboxId, direction, amount, reason, notes = '', performedBy = null, date = new Date() }) {
  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 3) throw httpErr(400, 'A reason is required for a manual cashbox adjustment.');
  const dir = String(direction || '').toUpperCase();
  if (!['IN', 'OUT'].includes(dir)) throw httpErr(400, 'Direction must be IN or OUT.');

  return runInTransaction(async (session) => {
    const cashbox = await Cashbox.findById(cashboxId).session(session);
    if (!cashbox) throw httpErr(404, 'Cashbox not found.');
    const number = await getNextSequence('cashbox-adjustment', 'ADJ', session);
    const cleanNotes = String(notes || '').trim();
    const out = await recordCashMovement({
      cashboxId,
      direction: dir,
      amount,
      currency: cashbox.currency,
      category: 'MANUAL_ADJUSTMENT',
      referenceType: 'ADJUSTMENT',
      referenceId: cashbox._id,
      referenceNumber: number,
      description: cleanNotes ? `${cleanReason} — ${cleanNotes}` : cleanReason,
      reason: cleanReason,
      performedBy,
      date,
    }, session);
    return { cashbox: out.cashbox, cashMove: out.cashMove, number };
  });
}

/**
 * Transfers funds between two cashboxes of the SAME currency (no auto-conversion).
 */
async function transferBetweenCashboxes({
  fromCashboxId,
  toCashboxId,
  amount,
  description = '',
  reason = '',
  performedBy = null,
  date = new Date(),
}) {
  if (!fromCashboxId || !toCashboxId) {
    const err = new Error('Both source and destination cashboxes are required.');
    err.statusCode = 400;
    throw err;
  }

  if (String(fromCashboxId) === String(toCashboxId)) {
    const err = new Error('Source and destination cashboxes must be different.');
    err.statusCode = 400;
    throw err;
  }

  const amtDec = toDecimal(amount);
  if (amtDec.lte(0)) {
    const err = new Error('Transfer amount must be greater than zero.');
    err.statusCode = 400;
    throw err;
  }

  const cleanAmount = amtDec.toDecimalPlaces(2).toNumber();

  return runInTransaction(async (session) => {
    const fromBox = await Cashbox.findById(fromCashboxId).session(session);
    const toBox = await Cashbox.findById(toCashboxId).session(session);

    if (!fromBox) {
      const err = new Error('Source cashbox not found.');
      err.statusCode = 404;
      throw err;
    }
    if (!toBox) {
      const err = new Error('Destination cashbox not found.');
      err.statusCode = 404;
      throw err;
    }
    if (!fromBox.isActive || !toBox.isActive) {
      const err = new Error('Both cashboxes must be active for a transfer.');
      err.statusCode = 400;
      throw err;
    }

    assertSameCurrency(fromBox.currency, toBox.currency, 'cashbox transfer');
    assertSufficientCash(fromBox.balance, cleanAmount, fromBox.name, fromBox.currency);

    const transferNumber = await getNextSequence('CASH_TRANSFER', 'TRF', session);

    const outResult = await recordCashMovement(
      {
        cashboxId: fromBox._id,
        direction: 'OUT',
        amount: cleanAmount,
        currency: fromBox.currency,
        category: 'CASHBOX_TRANSFER',
        referenceType: 'TRANSFER',
        referenceId: toBox._id,
        referenceNumber: transferNumber,
        description: description || `Transfer to ${toBox.name}`,
        reason: reason || `Transfer ${transferNumber}`,
        performedBy,
        date,
      },
      session
    );

    const inResult = await recordCashMovement(
      {
        cashboxId: toBox._id,
        direction: 'IN',
        amount: cleanAmount,
        currency: toBox.currency,
        category: 'CASHBOX_TRANSFER',
        referenceType: 'TRANSFER',
        referenceId: fromBox._id,
        referenceNumber: transferNumber,
        description: description || `Transfer from ${fromBox.name}`,
        reason: reason || `Transfer ${transferNumber}`,
        performedBy,
        date,
      },
      session
    );

    await logAudit(
      {
        entityType: 'CashboxTransfer',
        entityId: null,
        entityNumber: transferNumber,
        action: 'TRANSFER',
        reason: reason || description || `Transfer from ${fromBox.name} to ${toBox.name}`,
        before: {
          fromCashboxId: fromBox._id,
          fromBalance: outResult.cashMove.balanceBefore,
          toCashboxId: toBox._id,
          toBalance: inResult.cashMove.balanceBefore,
        },
        after: {
          fromCashboxId: fromBox._id,
          fromBalance: outResult.cashMove.balanceAfter,
          toCashboxId: toBox._id,
          toBalance: inResult.cashMove.balanceAfter,
        },
        performedBy,
        timestamp: date,
      },
      session
    );

    return {
      transferNumber,
      currency: fromBox.currency,
      amount: cleanAmount,
      from: outResult,
      to: inResult,
    };
  });
}

/**
 * Reverses a cash movement (`CashMove`) by recording the opposite movement (`IN` <-> `OUT`)
 * inside a transaction and logging an audit entry.
 */
async function reverseCashMovement({
  cashMoveId,
  reason = '',
  performedBy = null,
  date = new Date(),
}) {
  if (!cashMoveId) {
    const err = new Error('cashMoveId is required.');
    err.statusCode = 400;
    throw err;
  }

  return runInTransaction(async (session) => {
    const originalMove = await CashMove.findById(cashMoveId).session(session);
    if (!originalMove) {
      const err = new Error('Cash movement not found.');
      err.statusCode = 404;
      throw err;
    }

    const oppositeDirection = originalMove.direction === 'IN' ? 'OUT' : 'IN';
    const reversalReason =
      reason || `Reversal of ${originalMove.direction} movement (${originalMove._id})`;

    const res = await recordCashMovement(
      {
        cashboxId: originalMove.cashboxId,
        direction: oppositeDirection,
        amount: originalMove.amount,
        currency: originalMove.currency,
        category: 'REVERSAL',
        referenceType: originalMove.referenceType || 'CASH_MOVE',
        referenceId: originalMove._id,
        referenceNumber: originalMove.referenceNumber || String(originalMove._id),
        description: reversalReason,
        reason: reversalReason,
        performedBy,
        date,
      },
      session
    );

    await logAudit(
      {
        entityType: 'CashMove',
        entityId: originalMove._id,
        entityNumber: originalMove.referenceNumber || String(originalMove._id),
        action: 'REVERSE',
        reason: reversalReason,
        before: {
          originalMoveId: originalMove._id,
          direction: originalMove.direction,
          amount: originalMove.amount,
          currency: originalMove.currency,
        },
        after: {
          reversalMoveId: res.cashMove._id,
          direction: oppositeDirection,
          newCashboxBalance: res.cashbox.balance,
        },
        performedBy,
        timestamp: date,
      },
      session
    );

    return {
      originalMove,
      reversalMove: res.cashMove,
      cashbox: res.cashbox,
    };
  });
}

/**
 * Fetches cashbox balance summary and chronological movements (`CashMove`) with optional date filters.
 */
async function getCashboxLedger(cashboxId, { from = null, to = null, limit = 200 } = {}) {
  const cashbox = await Cashbox.findById(cashboxId).lean();
  if (!cashbox) {
    const err = new Error('Cashbox not found.');
    err.statusCode = 404;
    throw err;
  }

  const query = { cashboxId: cashbox._id };
  if (from || to) {
    query.date = {};
    if (from) query.date.$gte = new Date(from);
    if (to) query.date.$lte = new Date(to);
  }

  const moves = await CashMove.find(query)
    .sort({ date: -1, createdAt: -1 })
    .limit(Number(limit) || 200)
    .lean();

  return {
    cashbox,
    currentBalance: cashbox.balance,
    currency: cashbox.currency,
    moves,
  };
}

const httpErr = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const escRx = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const byNewest = { date: -1, createdAt: -1, _id: -1 };

/**
 * Movements of one cashbox with opening and closing balance for the period.
 * opening = balance after the last movement before `from` (0 if there was none; with no `from`, the balance before the first movement).
 * closing = balance after the last movement up to `to` (the opening balance if there was none).
 */
async function getCashboxMovements({ cashboxId, from = null, to = null, direction = null, category = null, search = null, limit = 200 }) {
  const box = await Cashbox.findById(cashboxId).lean();
  if (!box) throw httpErr(404, 'Cashbox not found.');
  const q = { cashboxId: box._id };
  const d = String(direction || '').toUpperCase();
  if (['IN', 'OUT'].includes(d)) q.direction = d;
  if (category) q.category = String(category).toUpperCase();
  const range = {};
  if (from && !isNaN(new Date(from))) range.$gte = new Date(from);
  if (to && !isNaN(new Date(to))) range.$lte = new Date(to);
  if (Object.keys(range).length) q.date = range;
  if (search) {
    const rx = new RegExp(escRx(search), 'i');
    q.$or = [{ referenceNumber: rx }, { description: rx }];
  }
  const cap = Math.min(Math.max(parseInt(limit, 10) || 200, 1), 1000);

  const [rows, sums] = await Promise.all([
    CashMove.find(q).sort(byNewest).limit(cap).populate('performedBy', 'fullName').lean(),
    CashMove.aggregate([{ $match: q }, { $group: { _id: '$direction', total: { $sum: '$amount' } } }]),
  ]);
  const sum = (dir) => toDecimal((sums.find((s) => s._id === dir) || {}).total || 0).toDecimalPlaces(2).toNumber();

  // Opening and closing are about the whole cashbox in that period, whatever type filter is on.
  const own = { cashboxId: box._id };
  let opening;
  if (range.$gte) {
    const prev = await CashMove.findOne({ ...own, date: { $lt: range.$gte } }).sort(byNewest).lean();
    opening = prev ? prev.balanceAfter : 0;
  } else {
    const first = await CashMove.findOne(own).sort({ date: 1, createdAt: 1, _id: 1 }).lean();
    opening = first ? first.balanceBefore : box.balance;
  }
  const lastIn = await CashMove.findOne({ ...own, ...(range.$lte ? { date: { $lte: range.$lte } } : {}) }).sort(byNewest).lean();
  const closing = lastIn && (!range.$gte || lastIn.date >= range.$gte) ? lastIn.balanceAfter : opening;

  return { box, rows, summary: { in: sum('IN'), out: sum('OUT'), openingBalance: opening, closingBalance: closing, currency: box.currency } };
}

// Transfer = one OUT and one IN movement with the same TRF number. A cancelled one has REVERSAL movements with that number.
async function transferView(number) {
  const moves = await CashMove.find({ category: 'CASHBOX_TRANSFER', referenceNumber: number }).lean();
  const out = moves.find((m) => m.direction === 'OUT');
  const inn = moves.find((m) => m.direction === 'IN');
  if (!out || !inn) return null;
  const cancelled = await CashMove.findOne({ category: 'REVERSAL', referenceType: 'TRANSFER', referenceNumber: number }).sort({ date: -1 }).lean();
  const boxes = await Cashbox.find({ _id: { $in: [out.cashboxId, inn.cashboxId] } }).lean();
  const name = (id) => (boxes.find((b) => String(b._id) === String(id)) || {}).name || '';
  return {
    number,
    date: out.date,
    currency: out.currency,
    amount: out.amount,
    from: { cashboxId: String(out.cashboxId), cashbox: name(out.cashboxId), movementId: String(out._id) },
    to: { cashboxId: String(inn.cashboxId), cashbox: name(inn.cashboxId), movementId: String(inn._id) },
    description: out.description || '',
    status: cancelled ? 'CANCELLED' : 'POSTED',
    cancelledAt: cancelled ? cancelled.date : null,
    cancelReason: cancelled ? (cancelled.description || '') : '',
  };
}

async function listTransfers({ from = null, to = null, status = null, limit = 100 } = {}) {
  const q = { category: 'CASHBOX_TRANSFER', direction: 'OUT' };
  const range = {};
  if (from && !isNaN(new Date(from))) range.$gte = new Date(from);
  if (to && !isNaN(new Date(to))) range.$lte = new Date(to);
  if (Object.keys(range).length) q.date = range;
  const outs = await CashMove.find(q).sort(byNewest).limit(Math.min(Math.max(parseInt(limit, 10) || 100, 1), 500)).lean();
  const numbers = outs.map((m) => m.referenceNumber);
  const reversed = new Set((await CashMove.find({ category: 'REVERSAL', referenceType: 'TRANSFER', referenceNumber: { $in: numbers } }).lean()).map((m) => m.referenceNumber));
  const ids = new Set(); outs.forEach((m) => { ids.add(String(m.cashboxId)); ids.add(String(m.referenceId)); });
  const boxes = await Cashbox.find({ _id: { $in: [...ids] } }).lean();
  const name = (id) => (boxes.find((b) => String(b._id) === String(id)) || {}).name || '';
  let data = outs.map((m) => ({
    number: m.referenceNumber, date: m.date, currency: m.currency, amount: m.amount,
    from: { cashboxId: String(m.cashboxId), cashbox: name(m.cashboxId) },
    to: { cashboxId: String(m.referenceId), cashbox: name(m.referenceId) },
    status: reversed.has(m.referenceNumber) ? 'CANCELLED' : 'POSTED',
  }));
  const st = String(status || '').toUpperCase();
  if (st === 'POSTED' || st === 'CANCELLED') data = data.filter((t) => t.status === st);
  return data;
}

/**
 * Cancels a cashbox transfer: the money goes back from the receiving cashbox to the sending one.
 * Refused when the receiving cashbox no longer holds the amount (the normal "never below zero" rule).
 */
async function cancelCashboxTransfer({ number, reason = '', performedBy = null, date = new Date() }) {
  return runInTransaction(async (session) => {
    const moves = await CashMove.find({ category: 'CASHBOX_TRANSFER', referenceNumber: number }).session(session);
    const out = moves.find((m) => m.direction === 'OUT');
    const inn = moves.find((m) => m.direction === 'IN');
    if (!out || !inn) throw httpErr(404, 'Transfer not found.');
    const done = await CashMove.exists({ category: 'REVERSAL', referenceType: 'TRANSFER', referenceNumber: number }).session(session);
    if (done) throw httpErr(400, `Transfer ${number} is already cancelled.`);
    const note = String(reason || '').trim() || `Cancelled transfer ${number}`;

    // Receiving cashbox pays it back first: this is the step that can fail on a low balance.
    const back = await recordCashMovement({
      cashboxId: inn.cashboxId, direction: 'OUT', amount: inn.amount, currency: inn.currency,
      category: 'REVERSAL', referenceType: 'TRANSFER', referenceId: out.cashboxId, referenceNumber: number,
      description: note, reason: note, performedBy, date,
    }, session);
    const returned = await recordCashMovement({
      cashboxId: out.cashboxId, direction: 'IN', amount: out.amount, currency: out.currency,
      category: 'REVERSAL', referenceType: 'TRANSFER', referenceId: inn.cashboxId, referenceNumber: number,
      description: note, reason: note, performedBy, date,
    }, session);

    await logAudit({
      entityType: 'CashboxTransfer', entityId: null, entityNumber: number, action: 'CANCEL', reason: note,
      before: { status: 'POSTED' }, after: { status: 'CANCELLED', amount: out.amount, currency: out.currency },
      performedBy, timestamp: date,
    }, session);
    return { number, back, returned };
  });
}

module.exports = {
  getCashboxMovements,
  transferView,
  listTransfers,
  cancelCashboxTransfer,
  recordCashMovement,
  adjustCashbox,
  transferBetweenCashboxes,
  reverseCashMovement,
  getCashboxLedger,
};