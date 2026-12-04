const mongoose = require('mongoose');
const Invoice = require('../invoices/invoice');
const Customer = require('../customers/customer');
const Supplier = require('../suppliers/supplier');
const Payment = require('../invoices/payment');
const Collection = require('../collections/collection');
const SupplierPayment = require('../supplier-payments/supplierPayment');
const { toDto: invoiceDto, returnedMap } = require('../invoices/invoices.controller');
const { toDto: expenseDto } = require('../expenses/expenses.controller');
const { toDto: collectionDto } = require('../collections/collections.controller');
const { getExpensesReport, getCollectionsReport } = require('./reports.service');
const CashMove = require('../treasury/cashMove');
const Product = require('../inventory/product');
const WarehouseStock = require('../warehouses/warehouseStock');
const Warehouse = require('../warehouses/warehouse');
const { loadLowStock } = require('../settings/settings.service');
const Cashbox = require('../treasury/cashbox');
const { getInventoryValuation } = require('../inventory/inventory.service');
const { toDecimal } = require('../../shared/utils/money');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const n2 = (d) => toDecimal(d).toDecimalPlaces(2).toNumber();
const day = (d) => new Date(d).toISOString().slice(0, 10);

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
    const groupBy = String(req.query.groupBy || '').toLowerCase() === 'day' ? 'day' : 'month';
    const customerType = String(req.query.customerType || '').toUpperCase();
    const q = {};
    if (r.from || r.to) { q.date = {}; if (r.from) q.date.$gte = r.from; if (r.to) q.date.$lte = r.to; }
    if (customerId) q.customerId = customerId;
    // The form's customer type filter: the invoices of the customers of that type only.
    if (['CASH', 'CREDIT', 'WHOLESALE'].includes(customerType)) {
      const ids = await Customer.find({ type: customerType }).select('_id').lean();
      q.customerId = { $in: ids.map((c) => c._id) };
    }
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
    // The table groups by day or by month: invoices, sales and returns per currency, and the two totals apart.
    const buckets = {};
    for (const d of data) {
      if (d.rawStatus === 'CANCELLED') continue;
      const key = groupBy === 'day' ? d.date : String(d.date || '').slice(0, 7);
      const g = buckets[key] || (buckets[key] = { key, invoices: 0, salesUsd: 0, salesKz: 0, returnsUsd: 0, returnsKz: 0 });
      g.invoices += 1;
      g.salesUsd += Number(d.grossTotal?.usd) || 0;
      g.salesKz += Number(d.grossTotal?.kz) || 0;
      g.returnsUsd += Number(d.returned?.usd) || 0;
      g.returnsKz += Number(d.returned?.kz) || 0;
    }
    const groups = Object.keys(buckets).sort().map((k) => {
      const g = buckets[k];
      return {
        key: g.key, invoices: g.invoices,
        salesUsd: n2(g.salesUsd), salesKz: n2(g.salesKz), returnsUsd: n2(g.returnsUsd), returnsKz: n2(g.returnsKz),
        totalUsd: n2(g.salesUsd - g.returnsUsd), totalKz: n2(g.salesKz - g.returnsKz),
      };
    });
    const groupsTotal = groups.reduce((a, g) => ({
      invoices: a.invoices + g.invoices,
      salesUsd: n2(a.salesUsd + g.salesUsd), salesKz: n2(a.salesKz + g.salesKz),
      returnsUsd: n2(a.returnsUsd + g.returnsUsd), returnsKz: n2(a.returnsKz + g.returnsKz),
      totalUsd: n2(a.totalUsd + g.totalUsd), totalKz: n2(a.totalKz + g.totalKz),
    }), { invoices: 0, salesUsd: 0, salesKz: 0, returnsUsd: 0, returnsKz: 0, totalUsd: 0, totalKz: 0 });
    res.json({
      success: true,
      count: data.length,
      groupBy,
      summary: { total: outPair(total), collected: outPair(collected), open: outPair(open), grossTotal: outPair(gross), returned: outPair(returned), invoices: groupsTotal.invoices },
      groups,
      groupsTotal,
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
    res.json({ success: true, count: out.count, summary: out.summary, byCategory: out.byCategory, categories: out.categories, data: out.rows.map(expenseDto) });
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
    let asOf = new Date();
    if (req.query.asOf) {
      asOf = new Date(req.query.asOf);
      if (isNaN(asOf)) return fail(res, 400, 'Invalid asOf date.');
      if (/^\d{4}-\d{2}-\d{2}$/.test(String(req.query.asOf))) asOf.setUTCHours(23, 59, 59, 999);
    }
    const [cs, ss, lastPay, lastColl, lastSup] = await Promise.all([
      Customer.find({ isActive: { $ne: false } }).sort({ name: 1 }).lean(),
      Supplier.find({ isActive: { $ne: false } }).sort({ name: 1 }).lean(),
      Payment.aggregate([{ $match: { date: { $lte: asOf }, customerId: { $ne: null } } }, { $group: { _id: '$customerId', d: { $max: '$date' } } }]),
      Collection.aggregate([{ $match: { status: { $ne: 'CANCELLED' }, date: { $lte: asOf } } }, { $group: { _id: '$customerId', d: { $max: '$date' } } }]),
      SupplierPayment.aggregate([{ $match: { status: 'POSTED', date: { $lte: asOf } } }, { $group: { _id: '$supplierId', d: { $max: '$date' } } }]),
    ]);
    const lastOf = {};
    [...lastPay, ...lastColl].forEach((r) => { const k = String(r._id); if (!lastOf[k] || r.d > lastOf[k]) lastOf[k] = r.d; });
    const lastSupOf = {}; lastSup.forEach((r) => { lastSupOf[String(r._id)] = r.d; });
    const daysSince = (d) => (d ? Math.max(0, Math.floor((asOf - new Date(d)) / 86400000)) : null);
    const OVERDUE_DAYS = 30;
    // lastPayment = latest invoice payment or non-cancelled collection. overdue = owes money and
    // has paid nothing for more than 30 days (or never). Balances are always the current ones.
    let customers = cs.map((c) => {
      const last = lastOf[String(c._id)] || null;
      const days = daysSince(last);
      const owes = (c.balances?.usd || 0) > 0 || (c.balances?.kz || 0) > 0;
      return {
        id: String(c._id), code: c.code || '', name: c.name, phone: c.phone || '', type: c.type || 'CASH',
        balance: { usd: c.balances?.usd || 0, kz: c.balances?.kz || 0 },
        credit: { usd: c.creditBalances?.usd || 0, kz: c.creditBalances?.kz || 0 },
        lastPayment: last ? day(last) : null,
        daysSincePayment: days,
        overdue: owes && (days === null || days > OVERDUE_DAYS),
      };
    });
    let suppliers = ss.map((s) => {
      const last = lastSupOf[String(s._id)] || null;
      return {
        id: String(s._id), code: s.code || '', name: s.name, type: s.type,
        balance: { usd: s.balances?.usd || 0, kz: s.balances?.kz || 0 },
        advance: { usd: s.creditBalances?.usd || 0, kz: s.creditBalances?.kz || 0 },
        lastPayment: last ? day(last) : null,
        daysSincePayment: daysSince(last),
      };
    });
    if (String(req.query.overdue || '') === 'true') customers = customers.filter((c) => c.overdue);
    if (onlyOpen) {
      customers = customers.filter((c) => c.balance.usd || c.balance.kz || c.credit.usd || c.credit.kz);
      suppliers = suppliers.filter((s) => s.balance.usd || s.balance.kz);
    }
    // The page's filters: customer type, what the balance is, and which currency the row must carry.
    const type = String(req.query.type || '').toUpperCase();
    if (['CASH', 'CREDIT', 'WHOLESALE'].includes(type)) customers = customers.filter((c) => c.type === type);
    const bal = String(req.query.balance || '').toLowerCase();
    if (bal === 'owes') customers = customers.filter((c) => c.balance.usd > 0 || c.balance.kz > 0);
    else if (bal === 'credit') customers = customers.filter((c) => c.credit.usd > 0 || c.credit.kz > 0);
    const cur = String(req.query.currency || '').toUpperCase();
    if (cur === 'USD') customers = customers.filter((c) => c.balance.usd > 0 || c.credit.usd > 0);
    else if (cur === 'KZ') customers = customers.filter((c) => c.balance.kz > 0 || c.credit.kz > 0);
    // Sorted the way the table reads: the biggest USD debt first, then the Kz one, then the name.
    customers.sort((a, b) => (b.balance.usd - a.balance.usd) || (b.balance.kz - a.balance.kz) || String(a.name).localeCompare(String(b.name)));
    const recv = pair(); const cred = pair(); const pay = pair();
    customers.forEach((c) => { addPair(recv, c.balance); addPair(cred, c.credit); });
    suppliers.forEach((s) => addPair(pay, s.balance));
    const owes = customers.filter((c) => c.balance.usd > 0 || c.balance.kz > 0);
    const overdueCount = customers.filter((c) => c.overdue).length;
    // The table pages; the cards above it count the whole filtered set, not the page.
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const totalCustomers = customers.length;
    const pageCustomers = customers.slice((page - 1) * limit, (page - 1) * limit + limit);
    res.json({
      success: true,
      asOf: day(asOf),
      overdueCustomers: overdueCount,
      summary: {
        customersOweUs: outPair(recv), weOweCustomers: outPair(cred), weOweSuppliers: outPair(pay),
        customersWithDebt: owes.length, overdueMoreThan30: overdueCount,
        totalUsd: n2(owes.reduce((a, c) => a + (c.balance.usd || 0), 0)),
        totalKz: n2(owes.reduce((a, c) => a + (c.balance.kz || 0), 0)),
      },
      pagination: { page, limit, total: totalCustomers, pages: Math.max(1, Math.ceil(totalCustomers / limit)) },
      customers: pageCustomers,
      suppliers,
    });
  } catch (e) { next(e); }
}

// GET /api/reports/inventory-valuation?includeInactive=true&warehouseId=&category=&currency=&stockStatus=
// The report page: one row per product per warehouse, with the value at cost, plus the cards above the table.
async function inventoryValuation(req, res, next) {
  try {
    const { warehouseId, category, currency, stockStatus } = req.query;
    if (warehouseId && !validId(warehouseId)) return fail(res, 400, 'Invalid warehouseId.');
    const out = await getInventoryValuation({ includeInactive: String(req.query.includeInactive || '') === 'true' });
    const rows = await inventoryRows({ warehouseId, category, currency, stockStatus });
    const tot = { usd: 0, kz: 0 };
    for (const r of rows) { if (r.currency === 'Kz') tot.kz += r.value; else tot.usd += r.value; }
    const min = await loadLowStock();
    const belowMinimum = rows.filter((r) => r.quantity > 0 && r.quantity <= r.minStock).length;
    res.json({
      success: true,
      data: out,
      productsCount: new Set(rows.map((r) => r.productId)).size,
      belowMinimum,
      totals: { usd: n2(tot.usd), kz: n2(tot.kz) },
      rows,
    });
  } catch (e) { next(e); }
}

// GET /api/reports/debts-aging?customerId=
// Open invoice amounts (net of returns) in age buckets, per currency. Age counts from the due date,
// or from the invoice date when there is none. Not yet due = current.
async function debtsAging(req, res, next) {
  try {
    const q = { status: { $ne: 'CANCELLED' } };
    if (req.query.customerId) {
      if (!validId(req.query.customerId)) return fail(res, 400, 'Invalid customerId.');
      q.customerId = req.query.customerId;
    }
    const rows = await Invoice.find(q).lean();
    const ret = await returnedMap(rows.map((r) => r._id));
    const names = ['current', 'd1_30', 'd31_60', 'd61_90', 'over90'];
    const buckets = {}; names.forEach((b) => { buckets[b] = pair(); });
    const byCustomer = {};
    const today = new Date(); today.setHours(0, 0, 0, 0);
    for (const inv of rows) {
      const d = invoiceDto(inv, ret[String(inv._id)]);
      if (!d.open.usd && !d.open.kz) continue;
      const base = new Date(inv.dueDate || inv.date); base.setHours(0, 0, 0, 0);
      const age = Math.floor((today - base) / 86400000);
      const b = age <= 0 ? 'current' : age <= 30 ? 'd1_30' : age <= 60 ? 'd31_60' : age <= 90 ? 'd61_90' : 'over90';
      addPair(buckets[b], d.open);
      const key = String(inv.customerId || 'walkin');
      if (!byCustomer[key]) { byCustomer[key] = { customerId: inv.customerId ? key : null, customer: d.customer, buckets: {}, invoices: 0 }; names.forEach((x) => { byCustomer[key].buckets[x] = pair(); }); }
      addPair(byCustomer[key].buckets[b], d.open); byCustomer[key].invoices += 1;
    }
    const fmt = (bk) => Object.fromEntries(names.map((x) => [x, outPair(bk[x])]));
    const total = pair(); names.forEach((x) => addPair(total, { usd: buckets[x].usd.toNumber(), kz: buckets[x].kz.toNumber() }));
    res.json({
      success: true,
      total: outPair(total),
      buckets: fmt(buckets),
      customers: Object.values(byCustomer).map((c) => ({ ...c, buckets: fmt(c.buckets) })),
    });
  } catch (e) { next(e); }
}

// One row per product per warehouse that holds it. The main warehouse keeps no row of its own: it holds what the
// others do not. Value is quantity times the product's cost, in the product's own currency.
async function inventoryRows({ warehouseId = null, category = null, currency = null, stockStatus = null } = {}) {
  const q = {};
  if (category && category !== 'All') q.category = category;
  if (currency && currency !== 'All') q.currency = currency;
  if (stockStatus === 'out') q['stock.available'] = { $lte: 0 };
  else if (stockStatus === 'low') q.$expr = { $lte: [{ $ifNull: ['$stock.available', 0] }, { $ifNull: ['$minStock', 0] }] };
  else if (stockStatus === 'in') q['stock.available'] = { $gt: 0 };
  const products = await Product.find(q).select('name sku cost currency stock minStock category').lean();
  const ids = products.map((p) => p._id);
  const [rows, whs, globalMin] = await Promise.all([
    WarehouseStock.find({ productId: { $in: ids } }).lean(),
    Warehouse.find({}).select('name isDefault').lean(),
    loadLowStock(),
  ]);
  const main = whs.find((w) => w.isDefault);
  const byProduct = new Map();
  for (const r of rows) {
    const k = String(r.productId);
    if (!byProduct.has(k)) byProduct.set(k, []);
    byProduct.get(k).push(r);
  }
  const out = [];
  for (const p of products) {
    const others = byProduct.get(String(p._id)) || [];
    const othersAvail = others.reduce((s, r) => s + (r.available || 0), 0);
    const lines = [];
    for (const r of others) {
      if (!r.available) continue;
      lines.push({ warehouseId: String(r.warehouseId), name: (whs.find((w) => String(w._id) === String(r.warehouseId)) || {}).name || '', quantity: r.available });
    }
    if (main) {
      const rest = Math.round(((p.stock?.available || 0) - othersAvail) * 1000000) / 1000000;
      if (rest > 0) lines.push({ warehouseId: String(main._id), name: main.name, quantity: rest });
    }
    for (const l of lines) {
      if (warehouseId && l.warehouseId !== String(warehouseId)) continue;
      out.push({
        productId: String(p._id), name: p.name, sku: p.sku, category: p.category || '',
        warehouseId: l.warehouseId, warehouseName: l.name,
        quantity: l.quantity, unitCost: p.cost || 0, currency: p.currency,
        value: n2(l.quantity * (p.cost || 0)),
        minStock: p.minStock === null || p.minStock === undefined ? globalMin : p.minStock,
      });
    }
  }
  return out;
}

// GET /api/reports  (the eight cards of the Reports screen, each with what it can do)
// "open" is the report endpoint itself; pdf and excel are the same data printed. Statement cards need a party id
// and can also be shared as a public link, which the others cannot.
const CATALOG = [
  { key: 'inventory-at-cost', title: 'Total inventory at cost', titleAr: 'إجمالي المخزون بسعر التكلفة', path: '/api/reports/inventory-valuation', params: ['warehouseId', 'category', 'currency', 'stockStatus'], formats: ['open', 'pdf', 'excel'], share: false, exportPath: '/api/reports/inventory-valuation/export' },
  { key: 'customer-debts', title: 'Customer debts', titleAr: 'مديونيات العملاء', path: '/api/reports/party-balances', params: ['party=customers'], formats: ['open', 'pdf', 'excel'], share: false, exportPath: '/api/reports/party-balances/export' },
  { key: 'supplier-debts', title: 'Supplier debts', titleAr: 'مديونيات الموردين', path: '/api/reports/party-balances', params: ['party=suppliers'], formats: ['open', 'pdf', 'excel'], share: false, exportPath: '/api/reports/party-balances/export' },
  { key: 'sales-by-period', title: 'Sales by period', titleAr: 'المبيعات حسب الفترة', path: '/api/reports/sales', params: ['from', 'to', 'customerId', 'status'], formats: ['open', 'pdf', 'excel'], share: false, exportPath: '/api/reports/sales/export' },
  { key: 'customer-statement', title: 'Customer statement', titleAr: 'كشف حساب عميل', path: '/api/customers/:id/statement', params: ['id', 'from', 'to'], formats: ['open', 'pdf', 'excel', 'share'], share: true, shareType: 'CUSTOMER_STATEMENT', exportPath: '/api/customers/:id/statement/export' },
  { key: 'supplier-statement', title: 'Supplier statement', titleAr: 'كشف حساب مورد', path: '/api/suppliers/:id/statement', params: ['id', 'from', 'to'], formats: ['open', 'pdf', 'excel', 'share'], share: true, shareType: 'SUPPLIER_STATEMENT', exportPath: '/api/suppliers/:id/statement/export' },
  { key: 'cashbox-movements', title: 'Cashbox movements', titleAr: 'حركة الخزائن', path: '/api/reports/cashbox-movements', params: ['from', 'to', 'cashboxId', 'currency'], formats: ['open', 'pdf', 'excel'], share: false, exportPath: '/api/reports/cashbox-movements/export' },
  { key: 'expenses-by-category', title: 'Expenses by category', titleAr: 'المصروفات حسب النوع', path: '/api/reports/expenses', params: ['from', 'to'], formats: ['open', 'pdf', 'excel'], share: false, exportPath: '/api/reports/expenses/export' },
];

// GET /api/reports
async function catalog(req, res) {
  res.json({ success: true, total: CATALOG.length, data: CATALOG });
}

// GET /api/reports/cashbox-movements?from=&to=&cashboxId=&currency=
// Every movement of every cashbox in the period, grouped per cashbox, with in/out kept per currency.
async function cashboxMovements(req, res, next) {
  try {
    const r = parseRange(req.query);
    if (r.error) return fail(res, 400, r.error);
    const { cashboxId, currency } = req.query;
    if (cashboxId && !validId(cashboxId)) return fail(res, 400, 'Invalid cashboxId.');
    const q = {};
    if (r.from || r.to) q.date = {};
    if (r.from) q.date.$gte = r.from;
    if (r.to) q.date.$lte = r.to;
    if (cashboxId) q.cashboxId = cashboxId;
    if (currency) q.currency = currency;
    const moves = await CashMove.find(q).sort({ date: 1 }).populate('performedBy', 'fullName').lean();
    const boxes = await Cashbox.find({}).select('name currency balance').lean();
    // The opening balance of the period is the box's balance now, less everything that moved since the period began.
    // Each box holds one currency, so opening, in, out and closing are all in that currency.
    const sinceFrom = {};
    const after = await CashMove.find(r.from ? { date: { $gte: r.from } } : {}).select('cashboxId direction amount').lean();
    for (const m of after) {
      const k = String(m.cashboxId);
      sinceFrom[k] = (sinceFrom[k] || 0) + (m.direction === 'IN' ? m.amount : -m.amount);
    }
    const byBox = {};
    for (const b of boxes) {
      const k = String(b._id);
      const opening = n2((b.balance || 0) - (sinceFrom[k] || 0));
      byBox[k] = { cashboxId: k, name: b.name, currency: b.currency, opening, inUsd: 0, outUsd: 0, inKz: 0, outKz: 0, in: 0, out: 0, count: 0 };
    }
    const rows = [];
    for (const m of moves) {
      const key = String(m.cashboxId);
      const g = byBox[key] || (byBox[key] = { cashboxId: key, name: '', currency: m.currency, opening: 0, inUsd: 0, outUsd: 0, inKz: 0, outKz: 0, in: 0, out: 0, count: 0 });
      g.count += 1;
      if (m.direction === 'IN') { g.in += m.amount; if (m.currency === 'Kz') g.inKz += m.amount; else g.inUsd += m.amount; }
      else { g.out += m.amount; if (m.currency === 'Kz') g.outKz += m.amount; else g.outUsd += m.amount; }
      rows.push({
        id: String(m._id), date: m.date, cashboxId: key, direction: m.direction, amount: m.amount,
        currency: m.currency, category: m.category || '', reason: m.description || '', referenceNumber: m.referenceNumber || '',
        user: (m.performedBy && m.performedBy.fullName) || '',
      });
    }
    const groups = Object.values(byBox).filter((g) => g.count > 0).map((g) => ({
      cashboxId: g.cashboxId, name: g.name, currency: g.currency, movements: g.count,
      opening: n2(g.opening), in: n2(g.in), out: n2(g.out), closing: n2(g.opening + g.in - g.out),
      inUsd: n2(g.inUsd), outUsd: n2(g.outUsd), inKz: n2(g.inKz), outKz: n2(g.outKz),
    }));
    // Totals stay apart per currency: they are never added across USD and Kz.
    const totals = groups.reduce((a, g) => {
      const k = g.currency === 'Kz' ? 'Kz' : 'Usd';
      a[`opening${k}`] += g.opening; a[`in${k}`] += g.in; a[`out${k}`] += g.out; a[`closing${k}`] += g.closing;
      return a;
    }, { openingUsd: 0, openingKz: 0, inUsd: 0, outUsd: 0, inKz: 0, outKz: 0, closingUsd: 0, closingKz: 0 });
    const rounded = {};
    for (const k of Object.keys(totals)) rounded[k] = n2(totals[k]);
    res.json({
      success: true, total: rows.length,
      from: r.from ? day(r.from) : null, to: r.to ? day(r.to) : null,
      totals: rounded,
      cashboxes: groups, data: rows,
    });
  } catch (e) { next(e); }
}

module.exports = { sales, expenses, collections, partyBalances, debtsAging, inventoryValuation, catalog, cashboxMovements, CATALOG };
