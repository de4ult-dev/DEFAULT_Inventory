const mongoose = require('mongoose');
const Invoice = require('../invoices/invoice');
const Customer = require('../customers/customer');
const Supplier = require('../suppliers/supplier');
const { toDto: invoiceDto, returnedMap } = require('../invoices/invoices.controller');
const { toDto: expenseDto } = require('../expenses/expenses.controller');
const { toDto: collectionDto } = require('../collections/collections.controller');
const { getExpensesReport, getCollectionsReport } = require('./reports.service');
const { getInventoryValuation } = require('../inventory/inventory.service');
const { toDecimal } = require('../../shared/utils/money');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const n2 = (d) => toDecimal(d).toDecimalPlaces(2).toNumber();

// "2026-12-02" as a "to" date means the end of that day.
function parseRange(q) {
  const out = {};
  if (q.from) {
    const d = new Date(q.from);
    if (isNaN(d)) return { error: 'Invalid from date.' };
    out.from = d;
  }
  if (q.to) {
    const d = new Date(q.to);
    if (isNaN(d)) return { error: 'Invalid to date.' };
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(q.to))) d.setUTCHours(23, 59, 59, 999);
    out.to = d;
  }
  if (out.from && out.to && out.from > out.to) return { error: 'from must be before to.' };
  return out;
}

const pair = () => ({ usd: toDecimal(0), kz: toDecimal(0) });
const addPair = (acc, p) => { acc.usd = acc.usd.plus(p.usd || 0); acc.kz = acc.kz.plus(p.kz || 0); };
const outPair = (acc) => ({ usd: n2(acc.usd), kz: n2(acc.kz) });

// GET /api/reports/sales?from=&to=&customerId=&status=paid|unpaid|partial|returned|cancelled
// Net of returns (same numbers as the invoice screens). Cancelled invoices are left out unless asked for.
async function sales(req, res, next) {
  try {
    const r = parseRange(req.query);
    if (r.error) return fail(res, 400, r.error);
    const { customerId, status } = req.query;
    if (customerId && !validId(customerId)) return fail(res, 400, 'Invalid customerId.');
    const q = {};
    if (r.from || r.to) { q.date = {}; if (r.from) q.date.$gte = r.from; if (r.to) q.date.$lte = r.to; }
    if (customerId) q.customerId = customerId;
    const rows = await Invoice.find(q).sort({ date: -1, createdAt: -1 }).lean();
    const ret = await returnedMap(rows.map((x) => x._id));
    let data = rows.map((x) => invoiceDto(x, ret[String(x._id)]));
    const want = String(status || '').toLowerCase();
    data = want ? data.filter((d) => d.status.toLowerCase() === want) : data.filter((d) => d.rawStatus !== 'CANCELLED');
    const total = pair(); const collected = pair(); const open = pair(); const gross = pair(); const returned = pair();
    for (const d of data) {
      if (d.rawStatus === 'CANCELLED') continue;
      addPair(total, d.total); addPair(collected, d.collected); addPair(open, d.open);
      addPair(gross, d.grossTotal); addPair(returned, d.returned);
    }
    res.json({
      success: true,
      count: data.length,
      summary: { total: outPair(total), collected: outPair(collected), open: outPair(open), grossTotal: outPair(gross), returned: outPair(returned) },
      data,
    });
  } catch (e) { next(e); }
}

// GET /api/reports/expenses?from=&to=&category=&cashboxId=
async function expenses(req, res, next) {
  try {
    const r = parseRange(req.query);
    if (r.error) return fail(res, 400, r.error);
    if (req.query.cashboxId && !validId(req.query.cashboxId)) return fail(res, 400, 'Invalid cashboxId.');
    const out = await getExpensesReport({ from: r.from || null, to: r.to || null, category: req.query.category || null, cashboxId: req.query.cashboxId || null });
    res.json({ success: true, count: out.count, summary: out.summary, byCategory: out.byCategory, data: out.rows.map(expenseDto) });
  } catch (e) { next(e); }
}

// GET /api/reports/collections?from=&to=&customerId=
async function collections(req, res, next) {
  try {
    const r = parseRange(req.query);
    if (r.error) return fail(res, 400, r.error);
    if (req.query.customerId && !validId(req.query.customerId)) return fail(res, 400, 'Invalid customerId.');
    const out = await getCollectionsReport({ from: r.from || null, to: r.to || null, customerId: req.query.customerId || null });
    res.json({ success: true, count: out.count, summary: out.summary, data: out.rows.map(collectionDto) });
  } catch (e) { next(e); }
}

// GET /api/reports/party-balances?onlyOpen=true
// Customers owe us (balance) or we owe them (credit); suppliers are owed by us. Per currency.
async function partyBalances(req, res, next) {
  try {
    const onlyOpen = String(req.query.onlyOpen || '') === 'true';
    const [cs, ss] = await Promise.all([
      Customer.find({ isActive: { $ne: false } }).sort({ name: 1 }).lean(),
      Supplier.find({ isActive: { $ne: false } }).sort({ name: 1 }).lean(),
    ]);
    let customers = cs.map((c) => ({
      id: String(c._id), name: c.name, phone: c.phone || '',
      balance: { usd: c.balances?.usd || 0, kz: c.balances?.kz || 0 },
      credit: { usd: c.creditBalances?.usd || 0, kz: c.creditBalances?.kz || 0 },
    }));
    let suppliers = ss.map((s) => ({
      id: String(s._id), name: s.name, type: s.type,
      balance: { usd: s.balances?.usd || 0, kz: s.balances?.kz || 0 },
    }));
    if (onlyOpen) {
      customers = customers.filter((c) => c.balance.usd || c.balance.kz || c.credit.usd || c.credit.kz);
      suppliers = suppliers.filter((s) => s.balance.usd || s.balance.kz);
    }
    const recv = pair(); const cred = pair(); const pay = pair();
    customers.forEach((c) => { addPair(recv, c.balance); addPair(cred, c.credit); });
    suppliers.forEach((s) => addPair(pay, s.balance));
    res.json({
      success: true,
      summary: { customersOweUs: outPair(recv), weOweCustomers: outPair(cred), weOweSuppliers: outPair(pay) },
      customers,
      suppliers,
    });
  } catch (e) { next(e); }
}

// GET /api/reports/inventory-valuation?includeInactive=true
async function inventoryValuation(req, res, next) {
  try {
    const out = await getInventoryValuation({ includeInactive: String(req.query.includeInactive || '') === 'true' });
    res.json({ success: true, data: out });
  } catch (e) { next(e); }
}

module.exports = { sales, expenses, collections, partyBalances, inventoryValuation };
