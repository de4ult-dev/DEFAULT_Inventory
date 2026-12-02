const mongoose = require('mongoose');
const Cashbox = require('./cashbox');
const CashMove = require('./cashMove');
const User = require('../users/user');
const { recordCashMovement, transferBetweenCashboxes } = require('./treasury.service');
const { runInTransaction } = require('../../shared/utils/transaction');
const { toDecimal, addMoney } = require('../../shared/utils/money');
const { normalizeCurrency } = require('../../shared/utils/guards');
const { logAudit } = require('../../shared/services/audit.service');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
const num = (v) => toDecimal(v).toDecimalPlaces(2).toNumber();
const httpErr = (code, message) => Object.assign(new Error(message), { statusCode: code });

const boxDto = (b) => ({
  id: String(b._id),
  name: b.name,
  currency: b.currency,
  balance: b.balance,
  isActive: b.isActive,
  status: b.isActive ? 'Active' : 'Inactive',
});

const moveDto = (m, extra = {}) => ({
  id: String(m._id),
  cashboxId: String(m.cashboxId && m.cashboxId._id ? m.cashboxId._id : m.cashboxId),
  date: day(m.date),
  direction: m.direction,
  amount: m.amount,
  currency: m.currency,
  balanceBefore: m.balanceBefore,
  balanceAfter: m.balanceAfter,
  category: m.category,
  referenceType: m.referenceType,
  referenceId: m.referenceId ? String(m.referenceId) : null,
  reference: m.referenceNumber || '',
  description: m.description || '',
  performedBy: m.performedBy && m.performedBy._id ? String(m.performedBy._id) : (m.performedBy ? String(m.performedBy) : null),
  performedByName: m.performedBy && m.performedBy.fullName ? m.performedBy.fullName : '',
  ...extra,
});

// GET /api/cashboxes?search=&currency=USD|Kz&status=active|inactive
// totals are per currency, never added together.
async function list(req, res, next) {
  try {
    const { search, currency, status } = req.query;
    const q = {};
    if (currency) {
      const c = normalizeCurrency(currency);
      if (['USD', 'Kz'].includes(c)) q.currency = c;
    }
    if (String(status || '').toLowerCase() === 'active') q.isActive = true;
    if (String(status || '').toLowerCase() === 'inactive') q.isActive = false;
    if (search) q.name = new RegExp(esc(search), 'i');
    const rows = await Cashbox.find(q).sort({ currency: 1, name: 1 }).lean();
    const totals = { usd: 0, kz: 0 };
    for (const r of rows) {
      if (!r.isActive) continue;
      const k = r.currency === 'USD' ? 'usd' : 'kz';
      totals[k] = addMoney(totals[k], r.balance, 2);
    }
    res.json({ success: true, total: rows.length, totals, data: rows.map(boxDto) });
  } catch (e) { next(e); }
}

async function getOne(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid cashbox id.');
    const b = await Cashbox.findById(req.params.id).lean();
    if (!b) return fail(res, 404, 'Cashbox not found.');
    res.json({ success: true, data: boxDto(b) });
  } catch (e) { next(e); }
}

// POST /api/cashboxes  body: { name, currency: 'USD'|'Kz', openingBalance? }
async function create(req, res, next) {
  try {
    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (!name) return fail(res, 400, 'Cashbox name is required.');
    const currency = normalizeCurrency(b.currency);
    if (!['USD', 'Kz'].includes(currency)) return fail(res, 400, 'Currency must be USD or Kz.');
    const opening = b.openingBalance === undefined || b.openingBalance === '' ? 0 : Number(b.openingBalance);
    if (!Number.isFinite(opening) || opening < 0) return fail(res, 400, 'Opening balance must be zero or more.');
    if (await Cashbox.exists({ name: new RegExp(`^${esc(name)}$`, 'i'), currency })) {
      return fail(res, 400, `A ${currency} cashbox named "${name}" already exists.`);
    }

    const box = await runInTransaction(async (session) => {
      const [created] = await Cashbox.create([{ name, currency, balance: 0 }], { session });
      await logAudit({
        entityType: 'Cashbox', entityId: created._id, entityNumber: name, action: 'CREATE',
        reason: `Created cashbox ${name} (${currency})`, before: null, after: { name, currency },
        performedBy: req.user._id,
      }, session);
      if (opening > 0) {
        await recordCashMovement({
          cashboxId: created._id, direction: 'IN', amount: opening, currency,
          category: 'OPENING_BALANCE', referenceType: 'OPENING', referenceId: created._id,
          referenceNumber: name, description: `Opening balance for ${name}`, reason: 'Opening balance',
          performedBy: req.user._id,
        }, session);
      }
      return Cashbox.findById(created._id).session(session).lean();
    });
    res.status(201).json({ success: true, data: boxDto(box) });
  } catch (e) { next(e); }
}

// PUT /api/cashboxes/:id  body: { name }  (currency and balance can never be edited here)
async function update(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid cashbox id.');
    const b = req.body || {};
    if (b.currency !== undefined || b.balance !== undefined) {
      return fail(res, 400, 'Currency and balance cannot be edited. Use a movement or a transfer.');
    }
    const box = await Cashbox.findById(req.params.id);
    if (!box) return fail(res, 404, 'Cashbox not found.');
    const name = String(b.name || '').trim();
    if (!name) return fail(res, 400, 'Cashbox name is required.');
    const before = { name: box.name };
    box.name = name;
    await box.save();
    await logAudit({
      entityType: 'Cashbox', entityId: box._id, entityNumber: name, action: 'UPDATE',
      reason: `Renamed cashbox to ${name}`, before, after: { name }, performedBy: req.user._id,
    });
    res.json({ success: true, data: boxDto(box.toObject()) });
  } catch (e) { next(e); }
}

// PATCH /api/cashboxes/:id/status  body: { isActive }  (never deleted; a box with money in it stays active)
async function setStatus(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid cashbox id.');
    const want = (req.body || {}).isActive;
    if (typeof want !== 'boolean') return fail(res, 400, 'isActive must be true or false.');
    const box = await Cashbox.findById(req.params.id);
    if (!box) return fail(res, 404, 'Cashbox not found.');
    if (!want && toDecimal(box.balance).gt(0)) {
      return fail(res, 400, `Cashbox "${box.name}" still holds ${box.balance} ${box.currency}. Move it out before deactivating.`);
    }
    box.isActive = want;
    await box.save();
    await logAudit({
      entityType: 'Cashbox', entityId: box._id, entityNumber: box.name, action: 'UPDATE',
      reason: want ? 'Activated' : 'Deactivated', before: { isActive: !want }, after: { isActive: want },
      performedBy: req.user._id,
    });
    res.json({ success: true, data: boxDto(box.toObject()) });
  } catch (e) { next(e); }
}

// GET /api/cashboxes/:id/movements?from=&to=&direction=in|out&category=&search=&limit=
async function movements(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid cashbox id.');
    const box = await Cashbox.findById(req.params.id).lean();
    if (!box) return fail(res, 404, 'Cashbox not found.');
    const { from, to, direction, category, search } = req.query;
    const q = { cashboxId: box._id };
    const d = String(direction || '').toUpperCase();
    if (['IN', 'OUT'].includes(d)) q.direction = d;
    if (category) q.category = String(category).toUpperCase();
    if (from || to) {
      q.date = {};
      if (from && !isNaN(new Date(from))) q.date.$gte = new Date(from);
      if (to && !isNaN(new Date(to))) q.date.$lte = new Date(to);
    }
    if (search) {
      const rx = new RegExp(esc(search), 'i');
      q.$or = [{ referenceNumber: rx }, { description: rx }];
    }
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 200, 1), 1000);
    const [rows, sums] = await Promise.all([
      CashMove.find(q).sort({ date: -1, createdAt: -1 }).limit(limit).populate('performedBy', 'fullName').lean(),
      CashMove.aggregate([{ $match: q }, { $group: { _id: '$direction', total: { $sum: '$amount' } } }]),
    ]);
    const sum = (dir) => num((sums.find((s) => s._id === dir) || {}).total || 0);
    res.json({
      success: true,
      total: rows.length,
      cashbox: boxDto(box),
      summary: { in: sum('IN'), out: sum('OUT'), currency: box.currency },
      data: rows.map((m) => moveDto(m)),
    });
  } catch (e) { next(e); }
}

// GET /api/cashboxes/movements/:moveId  (movement details screen)
async function movementDetail(req, res, next) {
  try {
    if (!validId(req.params.moveId)) return fail(res, 400, 'Invalid movement id.');
    const m = await CashMove.findById(req.params.moveId).populate('performedBy', 'fullName').lean();
    if (!m) return fail(res, 404, 'Movement not found.');
    const box = await Cashbox.findById(m.cashboxId).lean();
    let counterpart = null;
    if (m.category === 'CASHBOX_TRANSFER' && m.referenceNumber) {
      const other = await CashMove.findOne({ referenceNumber: m.referenceNumber, category: 'CASHBOX_TRANSFER', _id: { $ne: m._id } }).lean();
      if (other) {
        const ob = await Cashbox.findById(other.cashboxId).lean();
        counterpart = { movementId: String(other._id), cashboxId: String(other.cashboxId), cashbox: ob ? ob.name : '' };
      }
    }
    res.json({
      success: true,
      data: moveDto(m, { cashbox: box ? box.name : '', cashboxCurrency: box ? box.currency : m.currency, counterpart }),
    });
  } catch (e) { next(e); }
}

// POST /api/cashboxes/transfer  body: { fromCashboxId, toCashboxId, amount, description? }
// Same currency only, no conversion.
async function transfer(req, res, next) {
  try {
    const b = req.body || {};
    if (!validId(b.fromCashboxId) || !validId(b.toCashboxId)) return fail(res, 400, 'Valid fromCashboxId and toCashboxId are required.');
    if (b.exchangeRate !== undefined && b.exchangeRate !== null) return fail(res, 400, 'Exchange rate is not allowed on transfers. Both cashboxes must use the same currency.');
    if (!(Number(b.amount) > 0)) return fail(res, 400, 'Amount must be greater than zero.');
    const out = await transferBetweenCashboxes({
      fromCashboxId: b.fromCashboxId,
      toCashboxId: b.toCashboxId,
      amount: b.amount,
      description: b.description || '',
      performedBy: req.user._id,
    });
    res.status(201).json({
      success: true,
      data: {
        number: out.transferNumber,
        currency: out.currency,
        amount: out.amount,
        from: { cashboxId: String(out.from.cashbox._id), balance: out.from.cashbox.balance, movementId: String(out.from.cashMove._id) },
        to: { cashboxId: String(out.to.cashbox._id), balance: out.to.cashbox.balance, movementId: String(out.to.cashMove._id) },
      },
    });
  } catch (e) { next(e); }
}

module.exports = { list, getOne, create, update, setStatus, movements, movementDetail, transfer };
