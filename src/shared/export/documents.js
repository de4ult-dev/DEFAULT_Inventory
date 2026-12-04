// Print / export handlers for each document: GET /api/<documents>/:id/export?format=pdf|xlsx&lang=ar|en
// Each one asks the document's own getOne handler for its data (so the permissions, 400/404 answers and numbers are
// exactly what the app already shows) and turns that into a printable spec. Nothing is converted between currencies.
const { sendExport } = require('./index');
const { num } = require('./format');

// Runs an existing Express handler and returns what it would have sent.
function capture(handler, req) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      setHeader() { return this; },
      json(b) { resolve({ status: this.statusCode, body: b }); return this; },
    };
    Promise.resolve(handler({ ...req, params: req.params, query: req.query, user: req.user, headers: req.headers, body: {} }, res, reject)).catch(reject);
  });
}

const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
const money = (amount, cur) => (String(cur).toUpperCase() === 'USD' ? { usd: Number(amount) || 0, kz: 0 } : { usd: 0, kz: Number(amount) || 0 });

function make(getOneName, loadHandler, build) {
  return async function exportOne(req, res, next) {
    try {
      const got = await capture(loadHandler(), req);
      if (got.status !== 200 || !got.body || got.body.success === false || got.body.data === undefined) return res.status(got.status).json(got.body);
      return await sendExport(req, res, (lang, L) => build(got.body.data, L, lang, got.body));
    } catch (e) { return next(e); }
  };
}

// The item table every document shares. The discount column appears only when a line actually carries one, so
// documents without discounts print exactly as before.
const items = (L, rows) => {
  const withDiscount = rows.some((r) => r.disc !== undefined);
  // A return line says where the goods go: back to stock, or to the damaged bucket with no credit.
  const withCondition = rows.some((r) => r.condition !== undefined);
  return {
    heading: L('items'),
    columns: [
      { key: 'name', label: L('item'), weight: 4 },
      { key: 'qty', label: L('qty'), weight: 1, align: 'end' },
      { key: 'price', label: L('unitPrice'), weight: 2, align: 'end', kind: 'money' },
      ...(withCondition ? [{ key: 'condition', label: L('condition'), weight: 2 }] : []),
      ...(withDiscount ? [{ key: 'disc', label: L('discount'), weight: 1, align: 'end' }] : []),
      { key: 'total', label: L('lineTotal'), weight: 2, align: 'end', kind: 'money' },
    ],
    rows,
  };
};

// What the discounts took off a document's lines, per currency.
const discountOff = (lines) => {
  const off = { usd: 0, kz: 0 };
  for (const i of lines || []) {
    if (!i.discountPercent) continue;
    const value = Number(i.quantity) * Number(i.unitPrice) - Number(i.lineTotal || 0);
    if (String(i.currency).toUpperCase() === 'USD') off.usd += value; else off.kz += value;
  }
  off.usd = Math.round(off.usd * 100) / 100;
  off.kz = Math.round(off.kz * 100) / 100;
  return off;
};

const returnInvoice = make('returns', () => require('../../modules/returns/returns.controller').getOne, (d, L) => ({
  fileName: 'Return', title: L('returnInvoice'), number: d.number, status: d.status === 'CANCELLED' ? 'Cancelled' : 'Posted',
  meta: [[L('customer'), d.customer || ''], [L('date'), d.date], [L('invoice'), d.invoiceNumber || ''], [L('reason'), d.reason || '']],
  tables: [items(L, (d.items || []).map((i) => ({
    name: `${i.sku ? `${i.sku}  ` : ''}${i.name || ''}`, qty: i.quantity, price: money(i.unitPrice, i.currency),
    condition: i.stockBucket === 'DAMAGED' ? L('damaged') : L('backToStock'),
    disc: i.discountPercent ? `${num(i.discountPercent)}%` : '-',
    total: money(i.lineTotal, i.currency),
  })))],
  totals: [
    ...((discountOff(d.items).usd || discountOff(d.items).kz) ? [{ label: L('discount'), ...discountOff(d.items) }] : []),
    { label: L('total'), bold: true, ...d.total }, { label: L('refunded'), ...d.refunded }, { label: L('credited'), ...d.credited },
  ],
  notes: d.cancelReason || '',
}));

const purchaseReturn = make('purchase-returns', () => require('../../modules/purchase-returns/purchaseReturns.controller').getOne, (d, L) => ({
  fileName: 'PurchaseReturn', title: L('purchaseReturn'), number: d.number, status: d.status === 'CANCELLED' ? 'Cancelled' : 'Posted',
  meta: [[L('supplier'), d.supplier || ''], [L('date'), day(d.date)], [L('sourceDocument'), d.sourceNumber || ''], [L('reason'), d.reason || '']],
  tables: [items(L, (d.lines || []).map((i) => ({
    name: `${i.sku ? `${i.sku}  ` : ''}${i.name || ''}`, qty: i.quantity, price: money(i.payableUnitCost, d.currency), total: money(i.lineTotal, d.currency),
  })))],
  totals: [{ label: L('total'), bold: true, ...d.total }],
  notes: d.cancelReason || '',
}));

const exchange = make('exchanges', () => require('../../modules/exchanges/exchanges.controller').getOne, (d, L) => {
  // Two sides, each in its own currency: what the customer handed back, and what we gave in return.
  const columns = (withCondition) => [
    { key: 'name', label: L('item'), weight: 4 },
    { key: 'qty', label: L('qty'), weight: 1, align: 'end' },
    { key: 'price', label: L('unitPrice'), weight: 2, align: 'end', kind: 'money' },
    ...(withCondition ? [{ key: 'condition', label: L('condition'), weight: 2 }] : []),
    { key: 'total', label: L('lineTotal'), weight: 2, align: 'end', kind: 'money' },
  ];
  // A line prints the price it is valued at, and its own total. An exchange made before unit prices existed
  // falls back to its cost, so an old document prints as it always did.
  const row = (line, withCondition) => ({
    name: `${line && line.skuSnapshot ? `${line.skuSnapshot}  ` : ''}${(line && line.nameSnapshot) || ''}`,
    qty: (line && line.quantity) || 0,
    price: money(line && line.unitPrice !== null && line.unitPrice !== undefined ? line.unitPrice : line && line.unitCost, line && line.currency),
    ...(withCondition ? { condition: line && line.stockBucket === 'DAMAGED' ? L('damaged') : L('backToStock') } : {}),
    total: money(line && line.totalValue, line && line.currency),
  });
  const diff = d.difference || { takenBack: { usd: 0, kz: 0 }, given: { usd: 0, kz: 0 }, paidByCustomer: { usd: 0, kz: 0 } };
  return {
    fileName: 'Exchange', title: L('exchange'), number: d.ref, status: d.status,
    meta: [
      [L('customer'), d.customer || ''], [L('date'), day(d.date)],
      [L('warehouse'), d.warehouse || ''], [L('createdBy'), d.createdBy || ''],
    ],
    tables: [
      { heading: L('takenBack'), columns: columns(true), rows: (d.takenLines || [d.incoming]).map((l) => row(l, true)) },
      { heading: L('given'), columns: columns(false), rows: (d.givenLines || [d.outgoing]).map((l) => row(l, false)) },
    ],
    // The difference per currency. USD and Kz are printed apart and never added together.
    totals: [
      { label: L('takenBack'), ...diff.takenBack },
      { label: L('given'), ...diff.given },
      { label: L('paidByCustomer'), bold: true, ...diff.paidByCustomer },
      ...(d.cashboxEffect ? [{ label: L('cashboxEffect'), ...money(d.cashboxEffect.amount, d.cashboxEffect.currency) }] : []),
    ],
    notes: d.reason || '',
  };
});

const collection = make('collections', () => require('../../modules/collections/collections.controller').getOne, (d, L) => ({
  fileName: 'Collection', title: L('collection'), number: d.number, status: d.status,
  meta: [
    [L('customer'), d.customer || ''], [L('date'), d.date], [L('amount'), `${num(d.amount)} ${d.currency}`],
    // Paid in one currency and settled in the other: the rate and both amounts are on the receipt.
    ...((d.debtCurrency && d.debtCurrency !== d.currency) ? [[L('rate'), num(d.rate)], [L('applied'), `${num(d.appliedAmount)} ${d.debtCurrency}`]] : []),
  ],
  // A collection against the customer balance has no invoices to list, so the receipt leaves the table out.
  tables: (d.allocations || []).length ? [{
    heading: L('invoices'),
    columns: [
      { key: 'invoice', label: L('invoice'), weight: 3 },
      { key: 'amount', label: L('amount'), weight: 2, align: 'end', kind: 'money' },
    ],
    rows: (d.allocations || []).map((a) => ({ invoice: a.invoiceNumber || '', amount: money(a.amount, a.currency) })),
  }] : [],
  totals: [{ label: L('amount'), bold: true, ...money(d.amount, d.currency) }],
  notes: d.notes,
}));

const supplierPayment = make('supplier-payments', () => require('../../modules/supplier-payments/supplierPayments.controller').getOne, (d, L) => ({
  fileName: 'SupplierPayment', title: L('supplierPayment'), number: d.number, status: d.status,
  meta: [[L('supplier'), d.supplier || ''], [L('date'), day(d.date)], [L('cashbox'), d.cashbox || ''], [L('amount'), `${num(d.amount)} ${d.currency}`]],
  tables: [],
  totals: [{ label: L('amount'), bold: true, ...d.paid }],
  notes: d.notes || d.cancelReason || '',
}));

const container = make('containers', () => require('../../modules/containers/containers.controller').getOne, (d, L) => ({
  fileName: 'Container', title: L('container'), number: d.ref, status: d.status,
  meta: [[L('supplier'), d.supplier || ''], [L('containerNumber'), d.containerNumber || ''], [L('departure'), d.departure || ''], [L('arrival'), d.arrival || ''], [L('date'), day(d.date)]],
  tables: [
    {
      heading: L('items'),
      columns: [
        { key: 'name', label: L('item'), weight: 4 },
        { key: 'qty', label: L('qty'), weight: 1, align: 'end' },
        { key: 'received', label: L('received'), weight: 1, align: 'end' },
        { key: 'cost', label: L('cost'), weight: 2, align: 'end', kind: 'money' },
        { key: 'total', label: L('lineTotal'), weight: 2, align: 'end', kind: 'money' },
      ],
      rows: (d.lines || []).map((i) => ({
        name: `${i.sku ? `${i.sku}  ` : ''}${i.name || ''}`, qty: i.quantity, received: i.receivedQuantity, cost: money(i.unitCost, d.currency), total: money(i.lineTotal, d.currency),
      })),
    },
    ...((d.receipts || []).length ? [{
      heading: L('receipts'),
      columns: [
        { key: 'number', label: L('number'), weight: 2 },
        { key: 'date', label: L('date'), weight: 2 },
        { key: 'goods', label: L('goods'), weight: 2, align: 'end', kind: 'money' },
      ],
      rows: d.receipts.map((r) => ({ number: r.number, date: day(r.date), goods: money(r.goodsAmount, d.currency) })),
    }] : []),
  ],
  totals: [{ label: L('total'), bold: true, ...money(d.totalCost, d.currency) }],
  notes: d.notes,
}));

const transfer = make('transfers', () => require('../../modules/transfers/transfers.controller').getOne, (d, L) => ({
  fileName: 'Transfer', title: L('transfer'), number: d.ref, status: d.status,
  meta: [[L('from'), d.from || ''], [L('to'), d.to || ''], [L('date'), d.date], [L('invoice'), d.invoiceNumber || '']],
  tables: [{
    heading: L('items'),
    columns: [{ key: 'name', label: L('item'), weight: 4 }, { key: 'qty', label: L('qty'), weight: 1, align: 'end' }],
    rows: [{ name: `${d.sku ? `${d.sku}  ` : ''}${d.product || ''}`, qty: d.qty }],
  }],
  totals: [],
  notes: d.notes,
}));

// The audit log page's Export button: the same filters as the page, printed.
const auditLog = async function exportAuditLog(req, res, next) {
  try {
    const ctrl = require('../../modules/audit/audit.controller');
    const query = { ...req.query, page: '1', limit: '1000' };
    const got = await capture(ctrl.list, { ...req, query });
    if (got.status !== 200 || !got.body || got.body.success === false) return res.status(got.status).json(got.body);
    const rows = got.body.data || [];
    return await sendExport(req, res, (lang, L) => ({
      fileName: 'AuditLog', title: L('auditLog'), number: '',
      meta: [[L('from'), (req.query && req.query.from) || ''], [L('to'), (req.query && req.query.to) || ''], [L('date'), day(new Date())]],
      tables: [{
        columns: [
          { key: 'date', label: L('date'), weight: 2.8 },
          { key: 'type', label: L('type'), weight: 2 },
          { key: 'ref', label: L('reference'), weight: 1.8 },
          { key: 'party', label: L('party'), weight: 2.2 },
          { key: 'amount', label: L('amount'), weight: 1.7, align: 'end' },
          // the name and the role it acted with, on one line
          { key: 'user', label: L('user'), weight: 4.4 },
        ],
        rows: rows.map((r) => ({
          date: r.timestamp ? new Date(r.timestamp).toISOString().slice(0, 16).replace('T', ' ') : '',
          type: lang === 'ar' ? r.typeAr : r.type,
          ref: r.reference || '',
          // A raw id is never printed in the Party column.
          party: /^[0-9a-f]{24}$/i.test(String(r.party || '').trim()) ? '' : (r.party || ''),
          // One column, the currency written with the amount, exactly like the page. Nothing is converted or summed.
          amount: r.amount === null || r.amount === undefined ? L('none') : `${num(r.amount)} ${r.currency || ''}`.trim(),
          // Who did it, and the role they were signed in with.
          user: r.userName ? `${r.userName}${r.userRole ? ` (${r.userRole})` : ''}` : '',
        })),
      }],
      totals: [],
    }));
  } catch (e) { return next(e); }
};

// The product list page's print/export button: the same filters as GET /api/products, printed.
// Every value stays in the product's own currency; the total is one figure per currency, never added together.
const productList = reportHandler(() => require('../../modules/products/products.controller').list, (b, L, lang, req) => {
  const rows = b.data || [];
  const q = req.query || {};
  const value = { usd: 0, kz: 0 };
  for (const p of rows) {
    const v = (Number(p.stock) || 0) * (Number(p.cost) || 0);
    if (String(p.currency).toUpperCase() === 'USD') value.usd += v; else value.kz += v;
  }
  const status = q.status === 'active' ? L('active') : q.status === 'inactive' ? L('inactive') : L('all');
  return {
    fileName: 'Products', title: L('productList'), number: '',
    meta: [
      [L('category'), !q.category || q.category === 'All' ? L('all') : q.category],
      [L('status'), status],
      [L('lowStockOnly'), q.lowStock === 'true' ? L('yes') : ''],
      [L('search'), q.search || ''],
      [L('productCount'), String(rows.length)],
      [L('date'), day(new Date())],
    ],
    tables: [{
      columns: [
        // Weights are the width each column needs on A4 (a barcode is 13 digits, an amount is "108,000.00 Kz").
        { key: 'sku', label: L('sku'), weight: 45 },
        { key: 'barcode', label: L('barcode'), weight: 77 },
        { key: 'name', label: L('product'), weight: 80 },
        { key: 'category', label: L('category'), weight: 60 },
        { key: 'stock', label: L('stock'), weight: 40, align: 'end' },
        { key: 'cost', label: L('cost'), weight: 68, align: 'end', kind: 'amount' },
        { key: 'price', label: L('price'), weight: 68, align: 'end', kind: 'amount' },
        { key: 'value', label: L('value'), weight: 68, align: 'end', kind: 'amount' },
      ],
      rows: rows.map((p) => ({
        sku: p.sku,
        barcode: p.barcode || '',
        // The Arabic name when the sheet is Arabic and the product has one.
        name: lang === 'ar' && p.nameAr ? p.nameAr : p.name,
        category: p.category || '',
        stock: p.stock,
        cost: { amount: p.cost, currency: p.currency },
        price: { amount: p.price, currency: p.currency },
        value: { amount: (Number(p.stock) || 0) * (Number(p.cost) || 0), currency: p.currency },
      })),
    }],
    totals: [{ label: L('stockValue'), bold: true, usd: Math.round(value.usd * 100) / 100, kz: Math.round(value.kz * 100) / 100 }],
  };
});

// ---- reports (same ?from=&to= filters as the statement endpoints)
const ENTRY = {
  en: { INVOICE: 'Invoice', COLLECTION: 'Collection', RETURN: 'Return', PAYMENT: 'Payment', CONTAINER_ORDER: 'Container order', CONTAINER_RECEIPT: 'Container receipt', LOCAL_PURCHASE: 'Local purchase', PURCHASE_RETURN: 'Purchase return', OPENING_BALANCE: 'Opening balance', EXCHANGE: 'Exchange', ADJUSTMENT: 'Adjustment' },
  ar: { INVOICE: 'فاتورة', COLLECTION: 'تحصيل', RETURN: 'مرتجع', PAYMENT: 'دفعة', CONTAINER_ORDER: 'طلب حاوية', CONTAINER_RECEIPT: 'استلام حاوية', LOCAL_PURCHASE: 'شراء محلي', PURCHASE_RETURN: 'مرتجع مشتريات', OPENING_BALANCE: 'رصيد افتتاحي', EXCHANGE: 'استبدال', ADJUSTMENT: 'تسوية' },
};
const entryName = (lang, type) => (ENTRY[lang] && ENTRY[lang][type]) || String(type || '').replace(/_/g, ' ').toLowerCase();
const period = (req, L) => [[L('from'), (req.query && req.query.from) || ''], [L('to'), (req.query && req.query.to) || '']];

function reportHandler(getHandler, build) {
  return async function exportReport(req, res, next) {
    try {
      const got = await capture(getHandler(), req);
      if (got.status !== 200 || !got.body || got.body.success === false) return res.status(got.status).json(got.body);
      return await sendExport(req, res, (lang, L) => build(got.body, L, lang, req));
    } catch (e) { return next(e); }
  };
}

const customerStatement = reportHandler(() => require('../../modules/customers/customers.controller').statement, (b, L, lang, req) => ({
  fileName: 'CustomerStatement', title: L('customerStatement'), number: '',
  meta: [[L('customer'), b.data.customer.name], [L('phone'), b.data.customer.phone || ''], ...period(req, L), [L('date'), day(new Date())]],
  tables: [{
    columns: [
      { key: 'date', label: L('date'), weight: 2 }, { key: 'type', label: L('type'), weight: 2 }, { key: 'ref', label: L('reference'), weight: 2 },
      { key: 'status', label: L('status'), weight: 2 }, { key: 'amount', label: L('amount'), weight: 2, align: 'end', kind: 'money' },
      { key: 'open', label: L('open'), weight: 2, align: 'end', kind: 'money' },
    ],
    rows: (b.data.entries || []).map((e) => ({ date: day(e.date), type: entryName(lang, e.entryType), ref: e.referenceNumber, status: e.status || '', amount: e.amounts, open: e.remaining || { usd: 0, kz: 0 } })),
  }],
  totals: [{ label: L('balance'), bold: true, ...b.data.summary.currentBalances }],
}));

const supplierStatement = reportHandler(() => require('../../modules/suppliers/suppliers.controller').statement, (b, L, lang, req) => ({
  fileName: 'SupplierStatement', title: L('supplierStatement'), number: '',
  meta: [[L('supplier'), b.supplier.name], ...period(req, L), [L('date'), day(new Date())]],
  tables: [{
    columns: [
      { key: 'date', label: L('date'), weight: 2 }, { key: 'type', label: L('type'), weight: 2 }, { key: 'ref', label: L('reference'), weight: 2 },
      { key: 'charged', label: L('weOwe'), weight: 2, align: 'end', kind: 'money' },
      { key: 'paid', label: L('paidMinus'), weight: 2, align: 'end', kind: 'money' },
      { key: 'run', label: L('balance'), weight: 2, align: 'end', kind: 'money' },
      { key: 'user', label: L('user'), weight: 2 },
    ],
    // The two sides of the ledger: what we owe (+) on the left, what we paid (-) on the right, and the balance after each line.
    rows: (b.data || []).map((e) => ({
      date: day(e.date), type: entryName(lang, e.entryType), ref: e.referenceNumber,
      charged: e.charged ? money(e.charged, e.currency) : '', paid: e.paid ? money(e.paid, e.currency) : '',
      run: e.runningBalance, user: e.user || '',
    })),
  }],
  totals: [
    { label: L('weOwe'), ...b.summary.charged },
    { label: L('paidMinus'), ...b.summary.paid },
    { label: L('balance'), bold: true, ...b.summary.closingBalance },
  ],
}));

const warehouseStock = reportHandler(() => require('../../modules/warehouses/warehouses.controller').stock, (b, L) => ({
  fileName: 'Stock', title: L('stockReport'), number: '',
  meta: [[L('warehouse'), b.warehouse.name], [L('date'), day(new Date())]],
  tables: [{
    columns: [
      { key: 'sku', label: L('sku'), weight: 2 }, { key: 'name', label: L('product'), weight: 4 },
      { key: 'available', label: L('available'), weight: 1, align: 'end' }, { key: 'damaged', label: L('damaged'), weight: 1, align: 'end' },
      { key: 'cost', label: L('cost'), weight: 2, align: 'end', kind: 'money' }, { key: 'value', label: L('value'), weight: 2, align: 'end', kind: 'money' },
    ],
    rows: (b.data || []).map((r) => ({ sku: r.sku, name: r.name, available: r.available, damaged: r.damaged, cost: money(r.cost, r.currency), value: money(r.value, r.currency) })),
  }],
  totals: [{ label: L('value'), bold: true, ...b.summary.value }],
}));

const cashboxMovements = reportHandler(() => require('../../modules/treasury/cashboxes.controller').movements, (b, L, lang, req) => ({
  fileName: 'Cashbox', title: L('cashboxReport'), number: '',
  meta: [[L('cashbox'), b.cashbox.name], [L('currency'), b.cashbox.currency], ...period(req, L), [L('date'), day(new Date())]],
  tables: [{
    columns: [
      { key: 'date', label: L('date'), weight: 2 }, { key: 'ref', label: L('reference'), weight: 2 }, { key: 'desc', label: L('description'), weight: 4 },
      { key: 'dir', label: L('direction'), weight: 1 }, { key: 'amount', label: L('amount'), weight: 2, align: 'end', kind: 'money' },
      { key: 'after', label: L('balance'), weight: 2, align: 'end', kind: 'money' },
    ],
    rows: (b.data || []).map((m) => ({ date: m.date, ref: m.reference || '', desc: m.description || '', dir: m.direction === 'IN' ? L('in') : L('out'), amount: money(m.amount, m.currency), after: money(m.balanceAfter, m.currency) })),
  }],
  totals: [
    { label: L('in'), ...money(b.summary.in, b.summary.currency) },
    { label: L('out'), ...money(b.summary.out, b.summary.currency) },
    { label: L('balance'), bold: true, ...money(b.summary.closingBalance, b.summary.currency) },
  ],
}));


// ---- The Reports screen's own exports. Each one prints the report endpoint's answer, so the page and the paper
// can never disagree: the export calls the same handler the screen calls.

// UNPAID reads as Unpaid on paper; the API's enum stays as it is.
const titleCase = (s) => String(s || '').toLowerCase().replace(/(^|\s)([a-z])/g, (m, a, b) => a + b.toUpperCase());

const salesReport = reportHandler(() => require('../../modules/reports/reports.controller').sales, (b, L, lang, req) => ({
  fileName: 'SalesReport', title: L('salesReport'), number: '',
  meta: [...period(req, L), [L('date'), day(new Date())]],
  tables: [{
    columns: [
      { key: 'date', label: L('date'), weight: 2 }, { key: 'num', label: L('number'), weight: 2 },
      { key: 'customer', label: L('customer'), weight: 4 }, { key: 'status', label: L('status'), weight: 2 },
      { key: 'total', label: L('total'), weight: 2, align: 'end', kind: 'money' },
      { key: 'collected', label: L('collected'), weight: 2, align: 'end', kind: 'money' },
      { key: 'open', label: L('open'), weight: 2, align: 'end', kind: 'money' },
    ],
    rows: (b.data || []).map((i) => ({
      date: day(i.date), num: i.number, customer: i.customer || '', status: titleCase(i.status),
      total: i.total, collected: i.collected, open: i.open,
    })),
  }],
  totals: [
    { label: L('total'), ...b.summary.total }, { label: L('collected'), ...b.summary.collected }, { label: L('open'), ...b.summary.open },
  ],
}));

const expensesReport = reportHandler(() => require('../../modules/reports/reports.controller').expenses, (b, L, lang, req) => ({
  fileName: 'ExpensesReport', title: L('expensesReport'), number: '',
  meta: [...period(req, L), [L('date'), day(new Date())]],
  tables: [{
    columns: [
      { key: 'date', label: L('date'), weight: 2 }, { key: 'num', label: L('number'), weight: 2 },
      { key: 'category', label: L('category'), weight: 3 }, { key: 'cashbox', label: L('cashbox'), weight: 3 },
      { key: 'status', label: L('status'), weight: 2 }, { key: 'amount', label: L('amount'), weight: 2, align: 'end', kind: 'money' },
    ],
    rows: (b.data || []).map((e) => ({
      date: e.date, num: e.number, category: e.category || '', cashbox: e.cashbox || '', status: e.status || '',
      amount: money(e.amount, e.currency),
    })),
  }],
  totals: [
    { label: L('total'), ...(b.summary && b.summary.usd !== undefined ? { usd: b.summary.usd, kz: b.summary.kz } : { usd: 0, kz: 0 }) },
  ],
}));

const partyBalancesReport = reportHandler(() => require('../../modules/reports/reports.controller').partyBalances, (b, L) => ({
  fileName: 'PartyBalances', title: L('partyBalancesReport'), number: '',
  meta: [[L('date'), day(new Date())]],
  tables: [
    {
      heading: L('customers'),
      columns: [
        { key: 'name', label: L('customer'), weight: 5 }, { key: 'code', label: L('code'), weight: 3 },
        { key: 'phone', label: L('phone'), weight: 3 },
        { key: 'balance', label: L('balance'), weight: 3, align: 'end', kind: 'money' },
        { key: 'credit', label: L('credit'), weight: 3, align: 'end', kind: 'money' },
        { key: 'last', label: L('lastPayment'), weight: 3 },
      ],
      rows: (b.customers || []).map((c) => ({ name: c.name, code: c.code || '', phone: c.phone || '', balance: c.balance, credit: c.credit, last: c.lastPayment || L('none') })),
    },
    {
      heading: L('suppliers'),
      columns: [
        { key: 'name', label: L('supplier'), weight: 5 }, { key: 'code', label: L('code'), weight: 3 },
        { key: 'type', label: L('type'), weight: 2 },
        { key: 'balance', label: L('balance'), weight: 3, align: 'end', kind: 'money' },
        { key: 'advance', label: L('credit'), weight: 3, align: 'end', kind: 'money' },
        { key: 'last', label: L('lastPayment'), weight: 3 },
      ],
      rows: (b.suppliers || []).map((x) => ({ name: x.name, code: x.code || '', type: x.type || '', balance: x.balance, advance: x.advance, last: x.lastPayment || L('none') })),
    },
  ],
  totals: [
    { label: L('customersOweUs'), ...b.summary.customersOweUs },
    { label: L('weOweSuppliers'), ...b.summary.weOweSuppliers },
  ],
}));

const inventoryValuationReport = reportHandler(() => require('../../modules/reports/reports.controller').inventoryValuation, (b, L) => ({
  fileName: 'InventoryValuation', title: L('inventoryValuationReport'), number: '',
  meta: [[L('date'), day(new Date())], [L('productCount'), String(b.productsCount || b.data.productsCount || 0)]],
  tables: [{
    columns: [
      { key: 'product', label: L('product'), weight: 5 }, { key: 'sku', label: L('sku'), weight: 3 },
      { key: 'wh', label: L('warehouse'), weight: 3 }, { key: 'qty', label: L('qty'), weight: 2, align: 'end' },
      { key: 'cost', label: L('unitPrice'), weight: 2, align: 'end' },
      { key: 'value', label: L('stockValue'), weight: 3, align: 'end', kind: 'money' },
    ],
    rows: (b.rows || []).map((r) => ({
      product: r.name, sku: r.sku, wh: r.warehouseName || '', qty: r.quantity,
      cost: r.unitCost, value: money(r.value, r.currency),
    })),
  }],
  totals: [
    { label: `${L('stockValue')} (${L('available')})`, ...b.data.available },
    { label: `${L('stockValue')} (${L('damaged')})`, ...b.data.damaged },
    { label: L('stockValue'), bold: true, ...(b.totals || b.data.total) },
  ],
}));

const cashboxMovementsReport = reportHandler(() => require('../../modules/reports/reports.controller').cashboxMovements, (b, L, lang, req) => ({
  fileName: 'CashboxMovements', title: L('cashboxReport'), number: '',
  meta: [...period(req, L), [L('date'), day(new Date())]],
  tables: [{
    columns: [
      { key: 'date', label: L('date'), weight: 2 }, { key: 'box', label: L('cashbox'), weight: 3 },
      { key: 'ref', label: L('reference'), weight: 3 }, { key: 'desc', label: L('description'), weight: 3 },
      { key: 'dir', label: L('direction'), weight: 2 }, { key: 'amount', label: L('amount'), weight: 3, align: 'end', kind: 'money' },
      { key: 'user', label: L('user'), weight: 2 },
    ],
    rows: (b.data || []).map((m) => ({
      date: day(m.date), box: (b.cashboxes || []).find((c) => c.cashboxId === m.cashboxId)?.name || '',
      ref: m.referenceNumber || '', desc: m.reason || '', dir: m.direction === 'IN' ? L('in') : L('out'),
      amount: money(m.amount, m.currency), user: m.user || '',
    })),
  }],
  totals: [
    { label: L('opening'), ...{ usd: b.totals.openingUsd, kz: b.totals.openingKz } },
    { label: L('in'), ...{ usd: b.totals.inUsd, kz: b.totals.inKz } },
    { label: L('out'), ...{ usd: b.totals.outUsd, kz: b.totals.outKz } },
    { label: L('closing'), bold: true, ...{ usd: b.totals.closingUsd, kz: b.totals.closingKz } },
  ],
}));

module.exports = { customerStatement, supplierStatement, warehouseStock, cashboxMovements, returnInvoice, purchaseReturn, collection, exchange, supplierPayment, container, transfer, auditLog, productList, capture,
  salesReport, expensesReport, partyBalancesReport, inventoryValuationReport, cashboxMovementsReport };
