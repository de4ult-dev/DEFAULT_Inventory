const mongoose = require('mongoose');
const Supplier = require('./supplier');
const User = require('../users/user');
const { getNextSequence } = require('../../shared/services/sequence.service');
const { createOpeningBalance } = require('../opening-balances/openingBalances.service');
const PurchaseOrder = require('../purchasing/purchaseOrder');
const SupplierPayment = require('../supplier-payments/supplierPayment');
const PurchaseReturn = require('../purchase-returns/purchaseReturn');
const OpeningBalance = require('../opening-balances/openingBalance');
const { toDecimal } = require('../../shared/utils/money');

function toDto(s) {
  return {
    id: String(s._id),
    code: s.code || '',
    name: s.name,
    type: s.type,
    defaultCurrency: s.defaultCurrency,
    city: s.city || '',
    phone: s.phone || '',
    email: s.email || '',
    taxNumber: s.taxNumber || '',
    contactPerson: s.contactPerson || '',
    address: s.address || '',
    notes: s.notes || '',
    balanceUsd: s.balances?.usd || 0, // المستحق للمورد
    balanceKz: s.balances?.kz || 0,
    creditUsd: s.creditBalances?.usd || 0, // دفعة مقدمة للمورد (سلفة)
    creditKz: s.creditBalances?.kz || 0,
    isActive: s.isActive,
    status: s.isActive ? 'Active' : 'Inactive',
    createdAt: s.createdAt,
  };
}


// The newest purchase order, payment or return date per supplier, as a yyyy-mm-dd string.
async function lastActivityBy(ids) {
  if (!ids.length) return new Map();
  const rows = await Promise.all([
    PurchaseOrder.aggregate([{ $match: { supplierId: { $in: ids } } }, { $group: { _id: '$supplierId', at: { $max: '$date' } } }]),
    SupplierPayment.aggregate([{ $match: { supplierId: { $in: ids } } }, { $group: { _id: '$supplierId', at: { $max: '$date' } } }]),
    PurchaseReturn.aggregate([{ $match: { supplierId: { $in: ids } } }, { $group: { _id: '$supplierId', at: { $max: '$date' } } }]),
  ]);
  const out = new Map();
  for (const list of rows) {
    for (const r of list) {
      if (!r.at) continue;
      const key = String(r._id);
      const cur = out.get(key);
      if (!cur || new Date(r.at) > new Date(cur)) out.set(key, new Date(r.at).toISOString().slice(0, 10));
    }
  }
  return out;
}

// GET /api/suppliers/summary: the three cards of the Suppliers screen, each currency apart.
async function summary(req, res, next) {
  try {
    const rows = await Supplier.find({ isActive: { $ne: false } }).select('balances').lean();
    const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
    let usd = 0;
    let kz = 0;
    for (const s of rows) { usd += Number(s.balances?.usd) || 0; kz += Number(s.balances?.kz) || 0; }
    res.json({ success: true, data: { count: rows.length, debtUsd: r2(usd), debtKz: r2(kz) } });
  } catch (e) { next(e); }
}

const fail = (res, code, message) => res.status(code).json({ success: false, message });

// A supplier with real movements cannot have its opening balance edited any more: the edit form shows
// it read-only and points at an adjustment document instead. An opening balance on its own does not lock it,
// so a supplier created by mistake can still be corrected before anything else happens to it.
async function hasTransactions(sid) {
  const [orders, payments, returns] = await Promise.all([
    PurchaseOrder.countDocuments({ supplierId: sid, status: { $ne: 'DRAFT' } }),
    SupplierPayment.countDocuments({ supplierId: sid, status: 'POSTED' }),
    PurchaseReturn.countDocuments({ supplierId: sid }),
  ]);
  return orders + payments + returns > 0;
}


// Reads the form's opening balance, either as { usd, kz } or as the two flat fields. Zero means no line at all.
function openingAmounts(b) {
  const src = b.openingBalance && typeof b.openingBalance === 'object' ? b.openingBalance : {};
  const usd = num2(src.usd ?? b.openingBalanceUsd);
  const kz = num2(src.kz ?? b.openingBalanceKz);
  if (Number.isNaN(usd) || Number.isNaN(kz)) return { error: 'The opening balance must be a non-negative number.' };
  if (usd < 0 || kz < 0) return { error: 'The opening balance cannot be negative.' };
  const lines = [];
  if (usd > 0) lines.push({ currency: 'USD', amount: usd });
  if (kz > 0) lines.push({ currency: 'Kz', amount: kz });
  return { lines };
}

function num2(v) {
  if (v === undefined || v === null || String(v).trim() === '') return 0;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isNaN(n) ? NaN : n;
}
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// GET /api/suppliers?search=&status=active|inactive&type=LOCAL|EXTERNAL
async function list(req, res, next) {
  try {
    const { search, status = 'all', type } = req.query;
    const q = {};
    if (status === 'active') q.isActive = true;
    if (status === 'inactive') q.isActive = false;
    if (['LOCAL', 'EXTERNAL'].includes(type)) q.type = type;
    if (search) {
      const rx = new RegExp(esc(search), 'i');
      q.$or = [{ name: rx }, { city: rx }, { phone: rx }, { code: rx }];
    }
    const rows = await Supplier.find(q).sort({ name: 1 }).lean();
    const last = await lastActivityBy(rows.map((r) => r._id));
    res.json({ success: true, total: rows.length, data: rows.map((r) => ({ ...toDto(r), lastActivity: last.get(String(r._id)) || null })) });
  } catch (e) { next(e); }
}

// GET /api/suppliers/:id
// The supplier page: the record, its three header cards (open container orders, last payment, whether the
// opening balance is still editable) and the newest ledger lines with the running balance per currency.
async function getOne(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid supplier id.');
    const s = await Supplier.findById(req.params.id).lean();
    if (!s) return fail(res, 404, 'Supplier not found.');
    const [openContainerOrders, lastPayment, locked, entries] = await Promise.all([
      PurchaseOrder.countDocuments({ supplierId: s._id, type: 'CONTAINER_ORDER', status: { $in: ['AWAITING_RECEIPT', 'PARTIAL'] } }),
      SupplierPayment.findOne({ supplierId: s._id, status: 'POSTED' }).sort({ date: -1, createdAt: -1 }).lean(),
      hasTransactions(s._id),
      supplierEntries(s),
    ]);
    const recentActivity = withRunningBalance(entries).slice(-6).reverse();
    res.json({
      success: true,
      data: {
        ...toDto(s),
        summary: {
          owed: { usd: s.balances?.usd || 0, kz: s.balances?.kz || 0 },
          advance: { usd: s.creditBalances?.usd || 0, kz: s.creditBalances?.kz || 0 },
          openContainerOrders,
          lastPayment: lastPayment ? { number: lastPayment.number, date: lastPayment.date, amount: lastPayment.amount, currency: lastPayment.currency } : null,
          openingBalanceLocked: locked,
        },
        recentActivity,
      },
    });
  } catch (e) { next(e); }
}

// POST /api/suppliers  body: { name, city, phone, address, notes, type, defaultCurrency }
async function create(req, res, next) {
  try {
    const b = req.body || {};
    if (!b.name || !String(b.name).trim()) return fail(res, 400, 'Supplier name is required.');
    const type = b.type === 'EXTERNAL' ? 'EXTERNAL' : 'LOCAL';
    const defaultCurrency = ['USD', 'Kz'].includes(b.defaultCurrency)
      ? b.defaultCurrency
      : type === 'EXTERNAL' ? 'USD' : 'Kz';
    const opening = openingAmounts(b);
    if (opening.error) return fail(res, 400, opening.error);

    const code = b.code && String(b.code).trim()
      ? String(b.code).trim().toUpperCase()
      : await getNextSequence('SUPPLIER', 'SUP');
    const s = await Supplier.create({
      code,
      name: b.name,
      type,
      defaultCurrency,
      city: b.city || '',
      phone: b.phone || '',
      email: b.email || '',
      taxNumber: b.taxNumber || '',
      contactPerson: b.contactPerson || '',
      address: b.address || '',
      notes: b.notes || '',
    });
    // The supplier form's opening balance: what we already owe, per currency, never converted.
    for (const line of opening.lines) {
      await createOpeningBalance({ kind: 'SUPPLIER', partyId: s._id, currency: line.currency, amount: line.amount, direction: 'PAYABLE', performedBy: req.user?._id || null });
    }
    const fresh = await Supplier.findById(s._id).lean();
    res.status(201).json({ success: true, data: toDto(fresh) });
  } catch (e) { next(e); }
}

// PUT /api/suppliers/:id  (الرصيد ما بيتعدلش من هنا)
async function update(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid supplier id.');
    const b = req.body || {};
    const s = await Supplier.findById(req.params.id);
    if (!s) return fail(res, 404, 'Supplier not found.');
    for (const f of ['name', 'city', 'phone', 'email', 'taxNumber', 'contactPerson', 'address', 'notes']) {
      if (b[f] !== undefined) s[f] = b[f];
    }
    if (['LOCAL', 'EXTERNAL'].includes(b.type)) s.type = b.type;
    if (['USD', 'Kz'].includes(b.defaultCurrency)) s.defaultCurrency = b.defaultCurrency;
    // The opening balance is a one-time line. Once the supplier has movements the edit form shows it read-only,
    // so an attempt to change it is refused here instead of being silently dropped.
    const wantsOpening = b.openingBalance !== undefined || b.openingBalanceUsd !== undefined || b.openingBalanceKz !== undefined;
    if (wantsOpening) {
      const opening = openingAmounts(b);
      if (opening.error) return fail(res, 400, opening.error);
      if (opening.lines.length) {
        if (await hasTransactions(s._id)) {
          return fail(res, 409, `The opening balance of ${s.name} is locked because the supplier has transactions. Correct it with an adjustment document.`);
        }
        for (const line of opening.lines) {
          await createOpeningBalance({ kind: 'SUPPLIER', partyId: s._id, currency: line.currency, amount: line.amount, direction: 'PAYABLE', performedBy: req.user?._id || null });
        }
      }
    }
    await s.save();
    const fresh = await Supplier.findById(s._id).lean();
    res.json({ success: true, data: toDto(fresh) });
  } catch (e) { next(e); }
}

async function setStatus(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid supplier id.');
    const { isActive } = req.body || {};
    if (typeof isActive !== 'boolean') return fail(res, 400, 'isActive (true/false) is required.');
    const s = await Supplier.findByIdAndUpdate(req.params.id, { isActive }, { new: true }).lean();
    if (!s) return fail(res, 404, 'Supplier not found.');
    res.json({ success: true, data: toDto(s) });
  } catch (e) { next(e); }
}

// Every ledger line of a supplier, oldest first, before any date filter: orders, receipts (for information),
// local purchases, payments, returns and posted opening balances.
async function supplierEntries(sup) {
  const sid = sup._id;
  const [orders, payments, openings, returns] = await Promise.all([
    PurchaseOrder.find({ supplierId: sid }).lean(),
    SupplierPayment.find({ supplierId: sid }).lean(),
    OpeningBalance.find({ kind: 'SUPPLIER', partyId: sid, status: 'POSTED' }).lean(),
    PurchaseReturn.find({ supplierId: sid }).lean(),
  ]);
  const entries = [];
  for (const o of orders) {
    if (o.status === 'DRAFT') continue;
    const cancelled = o.status === 'CANCELLED';
    if (o.type === 'CONTAINER_RECEIPT') {
      entries.push({ entryType: 'CONTAINER_RECEIPT', referenceNumber: o.number, date: o.date, status: o.status, currency: o.currency, amount: o.goodsAmount, effect: 0, informational: true, createdById: o.createdBy || null });
    } else if (o.type === 'LOCAL_PURCHASE') {
      if (o.status !== 'RECEIVED') continue; // only a received local purchase is owed
      entries.push({ entryType: 'LOCAL_PURCHASE', referenceNumber: o.number, date: o.date, status: o.status, currency: o.currency, amount: o.goodsAmount, effect: o.goodsAmount, createdById: o.createdBy || null });
    } else {
      entries.push({ entryType: 'CONTAINER_ORDER', referenceNumber: o.number, date: o.date, status: o.status, currency: o.currency, amount: o.goodsAmount, effect: cancelled ? 0 : o.goodsAmount, createdById: o.createdBy || null });
    }
  }
  for (const p of payments) {
    // A payment made in the other currency settles the debt at its rate: the ledger line is the settled amount,
    // in the debt's currency, so the running balance stays in one currency per line.
    const payCur = p.settleCurrency || p.currency;
    const payAmt = p.settledAmount === null || p.settledAmount === undefined ? p.amount : p.settledAmount;
    entries.push({ entryType: 'PAYMENT', referenceNumber: p.number, date: p.date, status: p.status, currency: payCur, amount: payAmt, paidIn: p.currency, paidAmount: p.amount, rate: p.rate || null, effect: p.status === 'CANCELLED' ? 0 : -payAmt, notes: p.notes || '', createdById: p.createdBy || null });
  }
  for (const r of returns) {
    // Goods sent back: what we owe goes down by the same amount, in the same currency.
    entries.push({ entryType: 'PURCHASE_RETURN', referenceNumber: r.number, date: r.date, status: r.status, currency: r.currency, amount: r.totalAmount, effect: r.status === 'CANCELLED' ? 0 : -r.totalAmount, createdById: r.createdBy || null });
  }
  for (const b of openings) {
    entries.push({ entryType: 'OPENING_BALANCE', referenceNumber: b.number, date: b.date, status: b.status, currency: b.currency, amount: b.amount, effect: b.amount, notes: b.notes || '', createdById: b.createdBy || null });
  }
  entries.sort((a, b) => new Date(a.date) - new Date(b.date) || String(a.referenceNumber).localeCompare(String(b.referenceNumber)));
  // Who created each document, and the two sides of the line the statement prints: what we owe (+) and what we paid (-).
  const ids = [...new Set(entries.map((e) => (e.createdById ? String(e.createdById) : '')).filter(Boolean))];
  const users = ids.length ? await User.find({ _id: { $in: ids } }).select('fullName').lean() : [];
  const nameById = new Map(users.map((u) => [String(u._id), u.fullName || '']));
  for (const e of entries) {
    e.user = e.createdById ? nameById.get(String(e.createdById)) || '' : '';
    e.charged = e.effect > 0 ? e.effect : 0;
    e.paid = e.effect < 0 ? -e.effect : 0;
    delete e.createdById;
  }
  return entries;
}

const key = (c) => (c === 'USD' ? 'usd' : 'kz');

// Adds the running balance, per currency, to each entry in the order given.
function withRunningBalance(entries) {
  const run = { usd: toDecimal(0), kz: toDecimal(0) };
  return entries.map((e) => {
    run[key(e.currency)] = run[key(e.currency)].plus(e.effect);
    return { ...e, runningBalance: { usd: run.usd.toDecimalPlaces(2).toNumber(), kz: run.kz.toDecimalPlaces(2).toNumber() } };
  });
}

// GET /api/suppliers/:id/statement?from=&to=&type=order|receipt|local|payment|opening
// What we owe the supplier, entry by entry, one running balance PER currency (never summed or converted).
// Container receipts are shown for information (the goods were already charged on the order; only a price
// difference moves the balance), so `reconciliation.difference` shows any gap to the stored balance.
async function statement(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid supplier id.');
    const sup = await Supplier.findById(req.params.id).lean();
    if (!sup) return fail(res, 404, 'Supplier not found.');
    let from = null; let to = null;
    if (req.query.from) { from = new Date(req.query.from); if (isNaN(from)) return fail(res, 400, 'Invalid from date.'); }
    if (req.query.to) {
      to = new Date(req.query.to); if (isNaN(to)) return fail(res, 400, 'Invalid to date.');
      if (/^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to))) to.setUTCHours(23, 59, 59, 999);
    }
    const wanted = String(req.query.type || '').toLowerCase();
    const TYPES = { order: 'CONTAINER_ORDER', receipt: 'CONTAINER_RECEIPT', local: 'LOCAL_PURCHASE', return: 'PURCHASE_RETURN', payment: 'PAYMENT', opening: 'OPENING_BALANCE' };
    if (wanted && !TYPES[wanted]) return fail(res, 400, 'Invalid type.');

    const entries = await supplierEntries(sup);

    const run = { usd: toDecimal(0), kz: toDecimal(0) };
    const opening = { usd: 0, kz: 0 };
    const out = [];
    let openingTaken = false;
    for (const e of entries) {
      if (to && new Date(e.date) > to) continue;
      if (from && new Date(e.date) < from) { run[key(e.currency)] = run[key(e.currency)].plus(e.effect); continue; }
      if (!openingTaken) { opening.usd = run.usd.toDecimalPlaces(2).toNumber(); opening.kz = run.kz.toDecimalPlaces(2).toNumber(); openingTaken = true; }
      run[key(e.currency)] = run[key(e.currency)].plus(e.effect);
      out.push({ ...e, runningBalance: { usd: run.usd.toDecimalPlaces(2).toNumber(), kz: run.kz.toDecimalPlaces(2).toNumber() } });
    }
    if (!openingTaken) { opening.usd = run.usd.toDecimalPlaces(2).toNumber(); opening.kz = run.kz.toDecimalPlaces(2).toNumber(); }
    const closing = { usd: run.usd.toDecimalPlaces(2).toNumber(), kz: run.kz.toDecimalPlaces(2).toNumber() };
    const charged = { usd: 0, kz: 0 }; const paid = { usd: 0, kz: 0 };
    // "paid" is cash actually paid out: a purchase return lowers what we owe, it is not a payment.
    out.forEach((e) => { if (e.effect > 0) charged[key(e.currency)] += e.effect; if (e.effect < 0 && e.entryType !== 'PURCHASE_RETURN') paid[key(e.currency)] -= e.effect; });
    const data = wanted ? out.filter((e) => e.entryType === TYPES[wanted]) : out;

    // Whole-history check against the stored balance (not limited by from/to)
    const all = { usd: toDecimal(0), kz: toDecimal(0) };
    entries.forEach((e) => { all[key(e.currency)] = all[key(e.currency)].plus(e.effect); });
    // owed minus any advance paid beyond what was owed (same currency)
    const stored = { usd: toDecimal(sup.balances?.usd || 0).minus(sup.creditBalances?.usd || 0).toDecimalPlaces(2).toNumber(), kz: toDecimal(sup.balances?.kz || 0).minus(sup.creditBalances?.kz || 0).toDecimalPlaces(2).toNumber() };
    res.json({
      success: true,
      supplier: toDto(sup),
      summary: {
        openingBalance: opening,
        charged: { usd: toDecimal(charged.usd).toDecimalPlaces(2).toNumber(), kz: toDecimal(charged.kz).toDecimalPlaces(2).toNumber() },
        paid: { usd: toDecimal(paid.usd).toDecimalPlaces(2).toNumber(), kz: toDecimal(paid.kz).toDecimalPlaces(2).toNumber() },
        closingBalance: closing,
        currentBalance: stored,
        advance: { usd: sup.creditBalances?.usd || 0, kz: sup.creditBalances?.kz || 0 },
      },
      reconciliation: {
        fromEntries: { usd: all.usd.toDecimalPlaces(2).toNumber(), kz: all.kz.toDecimalPlaces(2).toNumber() },
        stored,
        difference: { usd: toDecimal(stored.usd).minus(all.usd).toDecimalPlaces(2).toNumber(), kz: toDecimal(stored.kz).minus(all.kz).toDecimalPlaces(2).toNumber() },
      },
      total: data.length,
      data,
    });
  } catch (e) { next(e); }
}

module.exports = { list, getOne, summary, create, update, setStatus, statement };
