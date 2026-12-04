const Expense = require('./expense');
const Cashbox = require('../treasury/cashbox');
const { recordCashMovement } = require('../treasury/treasury.service');
const { convertWithManualRate } = require('../collections/collections.service');
const { runInTransaction } = require('../../shared/utils/transaction');
const { toDecimal } = require('../../shared/utils/money');
const { assertValidCurrency } = require('../../shared/utils/guards');
const { getNextSequence } = require('../../shared/services/sequence.service');
const { logAudit } = require('../../shared/services/audit.service');
const { assertActiveCategory, ensureZakatCategory } = require('./expenseCategories.service');
const { getSettings } = require('../settings/settings.service');

const ALLOWED_CATEGORIES = [
    'RENT',
    'SALARIES',
    'UTILITIES',
    'TRANSPORT',
    'OFFICE',
    'MAINTENANCE',
    'OTHER',
];

function normalizeCurrency(curr) {
    if (!curr) return curr;
    const trimmed = String(curr).trim();
    if (trimmed.toUpperCase() === 'USD') return 'USD';
    if (trimmed.toUpperCase() === 'KZ') return 'Kz';
    return trimmed;
}

// Approval comes ONLY from the authenticated user's role (SUPER_ADMIN or MANAGER).
// Flags or lists passed in by a caller are ignored, same rule as price overrides.
function hasManagerApproval({ userRole = null } = {}) {
    return typeof userRole === 'string' && ['SUPER_ADMIN', 'MANAGER'].includes(userRole);
}

// When must an expense wait for a manager? Kept in one place so the rule is easy to change.
// Today (Ahmed's ruling): every expense an accountant records waits, whatever the amount, and whether or
// not the cashbox holds the money. Managers and super admins are never held (they get the normal 400 when
// the money is not there). Approval itself still needs the money to be there: no overdraft, ever.
function needsManagerApproval({ userRole, enoughMoney }) {
    if (hasManagerApproval({ userRole })) return false;
    if (userRole === 'ACCOUNTANT') return true;
    return !enoughMoney;
}

function getCashboxBalanceByCurrency(cashbox, currency) {
    const norm = normalizeCurrency(currency);
    if (cashbox.balances && typeof cashbox.balances === 'object') {
        if (norm === 'USD' && cashbox.balances.usd !== undefined) {
            return toDecimal(cashbox.balances.usd);
        }
        if (norm === 'Kz' && cashbox.balances.kz !== undefined) {
            return toDecimal(cashbox.balances.kz);
        }
    }
    if (cashbox.balance !== undefined) {
        return toDecimal(cashbox.balance);
    }
    return toDecimal(0);
}

/**
 * Creates an expense (`EXP-...`) and records a cash payout (`OUT`) from the selected cashbox.
 * Enforces active cashbox, sufficient cashbox balance, manager approval when required,
 * and manual FX rate for cross-currency payouts.
 */
// Zakat: the SUPER_ADMIN sets one percentage (settings.zakatRate); the panel applies it to a base
// amount the user types, or takes a fixed amount instead. The result is an expense in one currency,
// never converted.
async function computeZakat({ method = 'PERCENT', baseAmount = null, amount = null } = {}) {
    const err = (message) => Object.assign(new Error(message), { statusCode: 400 });
    const mode = String(method || 'PERCENT').toUpperCase();
    if (!['PERCENT', 'FIXED'].includes(mode)) throw err('method must be PERCENT or FIXED.');

    const settings = await getSettings();
    // null means no rate has been configured. That is a configuration gap, not a reason to assume one.
    const ratePercent = Number.isFinite(settings.zakatRate) ? settings.zakatRate : null;

    if (mode === 'FIXED') {
        const fixed = toDecimal(amount === null || amount === undefined ? 0 : amount);
        if (fixed.lte(0)) throw err('A fixed zakat amount must be greater than zero.');
        return { method: 'FIXED', ratePercent, baseAmount: null, amount: fixed.toDecimalPlaces(2).toNumber() };
    }

    if (ratePercent === null) {
        throw Object.assign(
            new Error('The zakat rate is not configured. A SUPER_ADMIN sets the percentage in settings first.'),
            { statusCode: 409, code: 'ZAKAT_RATE_NOT_SET' }
        );
    }
    if (ratePercent <= 0) throw err('The zakat rate is 0, so a percentage of the base works out to nothing. Set a rate above zero or use a fixed amount.');
    const base = toDecimal(baseAmount === null || baseAmount === undefined ? 0 : baseAmount);
    if (base.lte(0)) throw err('The base amount must be greater than zero.');
    const due = base.times(ratePercent).div(100).toDecimalPlaces(2).toNumber();
    if (!(due > 0)) throw err('The zakat amount works out to zero. Check the base amount and the rate.');
    return { method: 'PERCENT', ratePercent, baseAmount: base.toDecimalPlaces(2).toNumber(), amount: due };
}

async function createExpense({
    category = 'OTHER',
    amount,
    currency = 'Kz',
    cashboxId,
    exchangeRate = null,
    isLumpSum = true,
    allowOverdraft = false,
    requireApproval = false,
    isApproved = false,
    approvedBy = null,
    permissions = [],
    userRole = null,
    description = '',
    periodFrom = null,
    periodTo = null,
    performedBy = null,
    date = new Date(),
    zakat = null,
}) {
    // A zakat expense takes its amount from the calculation, and files itself under ZAKAT.
    const zakatInfo = zakat ? await computeZakat(zakat) : null;
    if (zakatInfo) {
        await ensureZakatCategory();
        category = 'ZAKAT';
        amount = zakatInfo.amount;
    }

    const normalizedCategory = (await assertActiveCategory(category)).code;

    const amountDec = toDecimal(amount);
    if (amountDec.lte(0)) {
        const err = new Error('Expense amount must be greater than zero.');
        err.statusCode = 400;
        throw err;
    }

    if (requireApproval && !hasManagerApproval({ userRole })) {
        const err = new Error('Manager approval is required to record this expense.');
        err.statusCode = 403;
        throw err;
    }

    const expCurrency = normalizeCurrency(currency);
    assertValidCurrency(expCurrency, 'expense currency');

    return runInTransaction(async (session) => {
        const cashbox = await Cashbox.findById(cashboxId).session(session);
        if (!cashbox) {
            const err = new Error('Cashbox not found.');
            err.statusCode = 404;
            throw err;
        }

        if (cashbox.isActive === false) {
            const err = new Error(`Cashbox "${cashbox.name}" is inactive.`);
            err.statusCode = 400;
            throw err;
        }

        const cleanAmount = amountDec.toDecimalPlaces(2).toNumber();
        const conv = convertWithManualRate(
            cleanAmount,
            expCurrency,
            cashbox.currency,
            exchangeRate,
            2
        );

        const cashboxBalDec = getCashboxBalanceByCurrency(cashbox, cashbox.currency);
        const enoughMoney = !cashboxBalDec.lt(conv.convertedAmount);
        if (!allowOverdraft && needsManagerApproval({ userRole, enoughMoney })) {
            // Wait for a manager: the expense exists with a number but no cash moves yet.
            const pendingNumber = await getNextSequence('EXPENSE', 'EXP', session);
            const [pendingDoc] = await Expense.create([{
                number: pendingNumber, category: normalizedCategory, status: 'PENDING', amount: cleanAmount, currency: expCurrency,
                cashboxId: cashbox._id, cashboxNameSnapshot: cashbox.name, paidAmount: conv.convertedAmount, paidCurrency: cashbox.currency,
                exchangeRate: conv.rateUsed, isLumpSum: Boolean(isLumpSum), periodFrom: periodFrom || null, periodTo: periodTo || null, zakat: zakatInfo,
                approvedBy: null, description, date, createdBy: performedBy,
            }], { session });
            await logAudit({
                entityType: 'Expense', entityId: pendingDoc._id, entityNumber: pendingDoc.number, action: 'CREATE',
                party: cashbox.name,
                reason: description || `Expense ${pendingDoc.number} waiting for approval`, before: null,
                after: { number: pendingDoc.number, category: pendingDoc.category, status: 'PENDING', amount: pendingDoc.amount, currency: pendingDoc.currency, paidAmount: pendingDoc.paidAmount, paidCurrency: pendingDoc.paidCurrency },
                performedBy, timestamp: date,
            }, session);
            return { expense: pendingDoc, cashbox, cashMove: null, pending: true };
        }
        if (!allowOverdraft && !enoughMoney) {
            const err = new Error(
                `Insufficient balance in cashbox "${cashbox.name}" (${cashbox.currency}). Available: ${cashboxBalDec.toNumber()}, required: ${conv.convertedAmount}.`
            );
            err.statusCode = 400;
            throw err;
        }

        const number = await getNextSequence('EXPENSE', 'EXP', session);

        const cashRes = await recordCashMovement(
            {
                cashboxId: cashbox._id,
                direction: 'OUT',
                amount: conv.convertedAmount,
                currency: cashbox.currency,
                category: 'EXPENSE',
                referenceType: 'EXPENSE',
                referenceNumber: number,
                description: description || `${normalizedCategory} expense (${number})`,
                reason: description || `Expense ${number} [${normalizedCategory}]`,
                performedBy,
                date,
            },
            session
        );

        const [expenseDoc] = await Expense.create(
            [
                {
                    number,
                    category: normalizedCategory,
                    status: 'POSTED',
                    amount: cleanAmount,
                    currency: expCurrency,
                    cashboxId: cashbox._id,
                    cashboxNameSnapshot: cashbox.name,
                    paidAmount: conv.convertedAmount,
                    paidCurrency: cashbox.currency,
                    exchangeRate: conv.rateUsed,
                    isLumpSum: Boolean(isLumpSum),
                    periodFrom: periodFrom || null,
                    periodTo: periodTo || null,
                    zakat: zakatInfo,
                    approvedBy: hasManagerApproval({ userRole }) ? performedBy : null,
                    description,
                    date,
                    createdBy: performedBy,
                },
            ],
            { session }
        );

        await logAudit(
            {
                entityType: 'Expense',
                entityId: expenseDoc._id,
                entityNumber: expenseDoc.number,
                action: 'CREATE',
                party: cashbox.name,
                reason: description || `Created expense ${expenseDoc.number} [${normalizedCategory}]`,
                before: null,
                after: {
                    number: expenseDoc.number,
                    category: expenseDoc.category,
                    status: expenseDoc.status,
                    amount: expenseDoc.amount,
                    currency: expenseDoc.currency,
                    paidAmount: expenseDoc.paidAmount,
                    paidCurrency: expenseDoc.paidCurrency,
                    exchangeRate: expenseDoc.exchangeRate,
                },
                performedBy,
                timestamp: date,
            },
            session
        );

        return {
            expense: expenseDoc,
            cashbox: cashRes.cashbox,
            cashMove: cashRes.cashMove,
        };
    });
}

/**
 * Cancels/reverses a posted expense (`EXP-...`) and returns `paidAmount` to the cashbox (`IN`).
 */
async function cancelExpense({
    expenseId,
    reason = '',
    isApproved = false,
    approvedBy = null,
    permissions = [],
    userRole = null,
    requireApproval = true,
    performedBy = null,
    date = new Date(),
}) {
    if (!expenseId) {
        const err = new Error('expenseId is required.');
        err.statusCode = 400;
        throw err;
    }

    if (requireApproval && !hasManagerApproval({ userRole })) {
        const err = new Error('Manager approval is required to cancel an expense.');
        err.statusCode = 403;
        throw err;
    }

    return runInTransaction(async (session) => {
        const expense = await Expense.findById(expenseId).session(session);
        if (!expense) {
            const err = new Error('Expense not found.');
            err.statusCode = 404;
            throw err;
        }

        if (expense.status === 'CANCELLED') {
            const err = new Error(`Expense ${expense.number} is already cancelled.`);
            err.statusCode = 400;
            throw err;
        }
        if (expense.status !== 'POSTED') {
            const err = new Error(`Expense ${expense.number} is ${expense.status.toLowerCase()}: no money moved, so there is nothing to cancel. Use reject for a pending expense.`);
            err.statusCode = 400;
            throw err;
        }

        const cashbox = await Cashbox.findById(expense.cashboxId).session(session);
        if (!cashbox) {
            const err = new Error('Cashbox not found for expense reversal.');
            err.statusCode = 404;
            throw err;
        }

        if (cashbox.isActive === false) {
            const err = new Error(`Cashbox "${cashbox.name}" is inactive.`);
            err.statusCode = 400;
            throw err;
        }

        const refundAmt = toDecimal(expense.paidAmount).toDecimalPlaces(2).toNumber();
        const cancelReason = reason || `Cancelled expense ${expense.number}`;

        const cashRes = await recordCashMovement(
            {
                cashboxId: cashbox._id,
                direction: 'IN',
                amount: refundAmt,
                currency: expense.paidCurrency,
                category: 'EXPENSE_REVERSAL',
                referenceType: 'EXPENSE',
                referenceNumber: expense.number,
                description: cancelReason,
                reason: cancelReason,
                performedBy,
                date,
            },
            session
        );

        const beforeSnapshot = {
            status: expense.status,
            paidAmount: expense.paidAmount,
            paidCurrency: expense.paidCurrency,
        };

        expense.status = 'CANCELLED';
        expense.cancelReason = cancelReason;
        expense.cancelledAt = date;
        expense.cancelledBy = performedBy;
        await expense.save({ session });

        await logAudit(
            {
                entityType: 'Expense',
                entityId: expense._id,
                entityNumber: expense.number,
                action: 'CANCEL',
                reason: cancelReason,
                before: beforeSnapshot,
                after: {
                    status: expense.status,
                    cancelReason: expense.cancelReason,
                    cancelledAt: expense.cancelledAt,
                    refundedAmount: refundAmt,
                    refundedCurrency: expense.paidCurrency,
                },
                performedBy,
                timestamp: date,
            },
            session
        );

        return {
            expense,
            cashbox: cashRes.cashbox,
            cashMove: cashRes.cashMove,
        };
    });
}

/**
 * Edits a posted expense.
 * - category, description, date and period can be changed by anyone who may write expenses.
 * - amount, currency, cashbox or exchange rate change the money: the old payout goes back to its
 *   cashbox (EXPENSE_REVERSAL) and the new one is paid out, under the same EXP number. That needs
 *   a SUPER_ADMIN or MANAGER (decided by role only), like cancelling, and the same balance checks as creating.
 */
async function editExpense({ expenseId, changes = {}, userRole = null, performedBy = null, date = new Date() }) {
    const c = changes;
    const moneyKeys = ['amount', 'currency', 'cashboxId', 'exchangeRate'];
    const touchesMoney = moneyKeys.some((k) => c[k] !== undefined);
    if (touchesMoney && !hasManagerApproval({ userRole })) {
        const err = new Error('Manager approval is required to change the amount, currency or cashbox of an expense.');
        err.statusCode = 403;
        throw err;
    }
    const newCategory = c.category !== undefined ? (await assertActiveCategory(c.category)).code : null;

    return runInTransaction(async (session) => {
        const expense = await Expense.findById(expenseId).session(session);
        if (!expense) {
            const err = new Error('Expense not found.');
            err.statusCode = 404;
            throw err;
        }
        if (expense.status === 'CANCELLED') {
            const err = new Error(`Expense ${expense.number} is cancelled and cannot be edited.`);
            err.statusCode = 400;
            throw err;
        }
        if (expense.status === 'REJECTED') {
            const err = new Error(`Expense ${expense.number} was rejected and cannot be edited.`);
            err.statusCode = 400;
            throw err;
        }
        if (expense.status === 'PENDING' && touchesMoney) {
            const err = new Error(`Expense ${expense.number} is waiting for approval. Reject it and record a new one to change the amount, currency or cashbox.`);
            err.statusCode = 400;
            throw err;
        }
        const before = {
            category: expense.category, amount: expense.amount, currency: expense.currency, cashboxId: String(expense.cashboxId),
            paidAmount: expense.paidAmount, paidCurrency: expense.paidCurrency, exchangeRate: expense.exchangeRate,
            description: expense.description, date: expense.date, periodFrom: expense.periodFrom, periodTo: expense.periodTo,
        };

        let cashbox = null;
        if (touchesMoney) {
            const newAmount = c.amount !== undefined ? toDecimal(c.amount) : toDecimal(expense.amount);
            if (newAmount.lte(0)) {
                const err = new Error('Expense amount must be greater than zero.');
                err.statusCode = 400;
                throw err;
            }
            const newCurrency = c.currency !== undefined ? normalizeCurrency(c.currency) : expense.currency;
            assertValidCurrency(newCurrency, 'expense currency');
            const newBoxId = c.cashboxId !== undefined ? c.cashboxId : expense.cashboxId;
            const target = await Cashbox.findById(newBoxId).session(session);
            if (!target) {
                const err = new Error('Cashbox not found.');
                err.statusCode = 404;
                throw err;
            }
            if (target.isActive === false) {
                const err = new Error(`Cashbox "${target.name}" is inactive.`);
                err.statusCode = 400;
                throw err;
            }
            const cleanAmount = newAmount.toDecimalPlaces(2).toNumber();
            const conv = convertWithManualRate(cleanAmount, newCurrency, target.currency, c.exchangeRate === undefined ? null : c.exchangeRate, 2);

            // Old payout goes back first, so the balance check sees the money again.
            const oldBox = await Cashbox.findById(expense.cashboxId).session(session);
            if (!oldBox || oldBox.isActive === false) {
                const err = new Error('The original cashbox is missing or inactive.');
                err.statusCode = 400;
                throw err;
            }
            const note = `Edited expense ${expense.number}`;
            await recordCashMovement({
                cashboxId: oldBox._id, direction: 'IN', amount: expense.paidAmount, currency: expense.paidCurrency,
                category: 'EXPENSE_REVERSAL', referenceType: 'EXPENSE', referenceNumber: expense.number,
                description: note, reason: note, performedBy, date,
            }, session);
            const fresh = await Cashbox.findById(target._id).session(session);
            const have = getCashboxBalanceByCurrency(fresh, fresh.currency);
            if (have.lt(conv.convertedAmount)) {
                const err = new Error(`Insufficient balance in cashbox "${fresh.name}" (${fresh.currency}). Available: ${have.toNumber()}, required: ${conv.convertedAmount}.`);
                err.statusCode = 400;
                throw err;
            }
            const out = await recordCashMovement({
                cashboxId: fresh._id, direction: 'OUT', amount: conv.convertedAmount, currency: fresh.currency,
                category: 'EXPENSE', referenceType: 'EXPENSE', referenceNumber: expense.number,
                description: c.description !== undefined ? String(c.description) : (expense.description || note), reason: note,
                performedBy, date,
            }, session);
            cashbox = out.cashbox;
            expense.amount = cleanAmount;
            expense.currency = newCurrency;
            expense.cashboxId = fresh._id;
            expense.cashboxNameSnapshot = fresh.name;
            expense.paidAmount = conv.convertedAmount;
            expense.paidCurrency = fresh.currency;
            expense.exchangeRate = conv.rateUsed;
            expense.approvedBy = performedBy;
        }
        if (newCategory) expense.category = newCategory;
        if (c.description !== undefined) expense.description = String(c.description).trim();
        if (c.date !== undefined) expense.date = c.date;
        if (c.isLumpSum !== undefined) expense.isLumpSum = Boolean(c.isLumpSum);
        if (c.periodFrom !== undefined) expense.periodFrom = c.periodFrom;
        if (c.periodTo !== undefined) expense.periodTo = c.periodTo;
        if (expense.periodFrom && expense.periodTo && expense.periodFrom > expense.periodTo) {
            const err = new Error('periodFrom must be before periodTo.');
            err.statusCode = 400;
            throw err;
        }
        expense.updatedBy = performedBy;
        await expense.save({ session });

        await logAudit({
            entityType: 'Expense', entityId: expense._id, entityNumber: expense.number, action: 'UPDATE',
            party: cashbox ? cashbox.name : '',
            reason: touchesMoney ? 'Edited expense (money changed)' : 'Edited expense',
            before,
            after: {
                category: expense.category, amount: expense.amount, currency: expense.currency, cashboxId: String(expense.cashboxId),
                paidAmount: expense.paidAmount, paidCurrency: expense.paidCurrency, exchangeRate: expense.exchangeRate,
                description: expense.description, date: expense.date, periodFrom: expense.periodFrom, periodTo: expense.periodTo,
            },
            performedBy, timestamp: date,
        }, session);
        return { expense, cashbox };
    });
}

/**
 * A manager approves a pending expense: the money leaves the cashbox now and the expense becomes POSTED.
 * By role only (SUPER_ADMIN / MANAGER); nothing in the request can grant it. The cashbox must still hold the money.
 */
async function approveExpense({ expenseId, userRole = null, performedBy = null, date = new Date() }) {
    if (!hasManagerApproval({ userRole })) {
        const err = new Error('Manager approval is required to approve an expense.');
        err.statusCode = 403;
        throw err;
    }
    return runInTransaction(async (session) => {
        const expense = await Expense.findById(expenseId).session(session);
        if (!expense) { const err = new Error('Expense not found.'); err.statusCode = 404; throw err; }
        if (expense.status !== 'PENDING') {
            const err = new Error(`Expense ${expense.number} is ${expense.status.toLowerCase()}, not waiting for approval.`);
            err.statusCode = 400;
            throw err;
        }
        const note = expense.description || `${expense.category} expense (${expense.number})`;
        const cashRes = await recordCashMovement({
            cashboxId: expense.cashboxId, direction: 'OUT', amount: expense.paidAmount, currency: expense.paidCurrency,
            category: 'EXPENSE', referenceType: 'EXPENSE', referenceNumber: expense.number,
            description: note, reason: `Expense ${expense.number} [${expense.category}] approved`, performedBy, date: expense.date,
        }, session);
        expense.status = 'POSTED';
        expense.approvedBy = performedBy;
        expense.updatedBy = performedBy;
        await expense.save({ session });
        await logAudit({
            entityType: 'Expense', entityId: expense._id, entityNumber: expense.number, action: 'POST',
            party: cashRes.cashbox ? cashRes.cashbox.name : '',
            reason: `Approved expense ${expense.number}`, before: { status: 'PENDING' },
            after: { status: 'POSTED', approvedBy: String(performedBy), paidAmount: expense.paidAmount, paidCurrency: expense.paidCurrency },
            performedBy, timestamp: date,
        }, session);
        return { expense, cashbox: cashRes.cashbox, cashMove: cashRes.cashMove };
    });
}

/** A manager rejects a pending expense: it closes, no money ever moves. */
async function rejectExpense({ expenseId, reason = '', userRole = null, performedBy = null, date = new Date() }) {
    if (!hasManagerApproval({ userRole })) {
        const err = new Error('Manager approval is required to reject an expense.');
        err.statusCode = 403;
        throw err;
    }
    return runInTransaction(async (session) => {
        const expense = await Expense.findById(expenseId).session(session);
        if (!expense) { const err = new Error('Expense not found.'); err.statusCode = 404; throw err; }
        if (expense.status !== 'PENDING') {
            const err = new Error(`Expense ${expense.number} is ${expense.status.toLowerCase()}, not waiting for approval.`);
            err.statusCode = 400;
            throw err;
        }
        expense.status = 'REJECTED';
        expense.rejectReason = String(reason || '').trim();
        expense.rejectedAt = date;
        expense.rejectedBy = performedBy;
        expense.updatedBy = performedBy;
        await expense.save({ session });
        await logAudit({
            entityType: 'Expense', entityId: expense._id, entityNumber: expense.number, action: 'CANCEL',
            reason: expense.rejectReason || `Rejected expense ${expense.number}`, before: { status: 'PENDING' },
            after: { status: 'REJECTED', rejectedBy: String(performedBy) }, performedBy, timestamp: date,
        }, session);
        return { expense };
    });
}

module.exports = {
    ALLOWED_CATEGORIES,
    computeZakat,
    approveExpense,
    rejectExpense,
    needsManagerApproval,
    createExpense,
    editExpense,
    cancelExpense,
};