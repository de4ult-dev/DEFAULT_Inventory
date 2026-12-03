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
      if (got.status !== 200 || !got.body || !got.body.data) return res.status(got.status).json(got.body);
      return await sendExport(req, res, (lang, L) => build(got.body.data, L, lang));
    } catch (e) { return next(e); }
  };
}

const items = (L, rows) => ({
  heading: L('items'),
  columns: [
    { key: 'name', label: L('item'), weight: 4 },
    { key: 'qty', label: L('qty'), weight: 1, align: 'end' },
    { key: 'price', label: L('unitPrice'), weight: 2, align: 'end', kind: 'money' },
    { key: 'total', label: L('lineTotal'), weight: 2, align: 'end', kind: 'money' },
  ],
  rows,
});

const returnInvoice = make('returns', () => require('../../modules/returns/returns.controller').getOne, (d, L) => ({
  fileName: 'Return', title: L('returnInvoice'), number: d.number, status: d.status === 'CANCELLED' ? 'Cancelled' : 'Posted',
  meta: [[L('customer'), d.customer || ''], [L('date'), d.date], [L('invoice'), d.invoiceNumber || ''], [L('reason'), d.reason || '']],
  tables: [items(L, (d.items || []).map((i) => ({
    name: `${i.sku ? `${i.sku}  ` : ''}${i.name || ''}`, qty: i.quantity, price: money(i.unitPrice, i.currency), total: money(i.lineTotal, i.currency),
  })))],
  totals: [{ label: L('total'), bold: true, ...d.total }, { label: L('refunded'), ...d.refunded }, { label: L('credited'), ...d.credited }],
  notes: d.cancelReason || '',
}));

const collection = make('collections', () => require('../../modules/collections/collections.controller').getOne, (d, L) => ({
  fileName: 'Collection', title: L('collection'), number: d.number, status: d.status,
  meta: [[L('customer'), d.customer || ''], [L('date'), d.date], [L('amount'), `${num(d.amount)} ${d.currency}`]],
  tables: [{
    heading: L('invoices'),
    columns: [
      { key: 'invoice', label: L('invoice'), weight: 3 },
      { key: 'amount', label: L('amount'), weight: 2, align: 'end', kind: 'money' },
    ],
    rows: (d.allocations || []).map((a) => ({ invoice: a.invoiceNumber || '', amount: money(a.amount, a.currency) })),
  }],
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

module.exports = { returnInvoice, collection, supplierPayment, container, transfer, capture };
