const mongoose = require('mongoose');
const { assertWarehouseAccessOrDefault } = require('../warehouses/warehouses.core');
const Invoice = require('./invoice');
const InvoiceItem = require('./invoiceItems');
const Payment = require('./payment');
const { createInvoice, cancelInvoice } = require('./invoice.service');
const ReturnInvoice = require('../returns/returnInvoice');
const { getReturnedQtyByProduct } = require('../returns/returns.service');
const InvoiceDraft = require('./invoiceDraft');
const Warehouse = require('../warehouses/warehouse');
const Customer = require('../customers/customer');
const Product = require('../inventory/product');
const { canOverridePrice } = require('../../shared/utils/pricePermission');
const { makeDraftHandlers, baseDto, httpErr } = require('../../shared/utils/drafts');
const User = require('../users/user');
const { amountInWords } = require('../../shared/export/words');
const { num } = require('../../shared/export/format');

const { sendExport } = require('../../shared/export');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
const STATUS = { PAID: 'Paid', UNPAID: 'Unpaid', PARTIAL: 'Partial', CANCELLED: 'Cancelled', RETURNED: 'Returned' };

const startOfDay = (d) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// Two currencies, never added together: every money field is { usd, kz }.
// total / collected / open are NET of returns. Returned goods first cancel what the customer
// still owes; anything beyond that is money that went back (refund or customer credit).
// The stored invoice is never changed by a return; this is only how it is shown.
function toDto(inv, returned = { usd: 0, kz: 0 }) {
  const net = {};
  const open = {};
  const collected = {};
  for (const k of ['usd', 'kz']) {
    const ret = Math.min(returned[k] || 0, inv.totals[k]);
    net[k] = r2(inv.totals[k] - ret);
    open[k] = r2(Math.max(0, inv.remainingAmount[k] - ret));
    collected[k] = r2(net[k] - open[k]);
  }
  const hasReturn = (returned.usd || 0) > 0 || (returned.kz || 0) > 0;
  let status;
  if (inv.status === 'CANCELLED') status = 'CANCELLED';
  else if (hasReturn && net.usd === 0 && net.kz === 0) status = 'RETURNED';
  else if (open.usd === 0 && open.kz === 0) status = 'PAID';
  else if (collected.usd > 0 || collected.kz > 0) status = 'PARTIAL';
  else status = 'UNPAID';
  // Overdue: still owes something (net of returns) and the due date has passed.
  let overdueDays = 0;
  if (inv.dueDate && inv.status !== 'CANCELLED' && (open.usd > 0 || open.kz > 0)) {
    const diff = Math.floor((startOfDay(new Date()) - startOfDay(new Date(inv.dueDate))) / 86400000);
    if (diff > 0) overdueDays = diff;
  }
  return {
    id: String(inv._id),
    number: inv.number,
    warehouseId: inv.warehouseId ? String(inv.warehouseId) : null,
    dueDate: inv.dueDate ? day(inv.dueDate) : null,
    overdue: overdueDays > 0,
    overdueDays,
    customerId: inv.customerId ? String(inv.customerId) : null,
    customer: inv.customerNameSnapshot,
    walkIn: !inv.customerId,
    type: inv.type,
    date: day(inv.date),
    total: net,
    collected,
    open,
    grossTotal: { usd: inv.totals.usd, kz: inv.totals.kz },
    // Only a cash sale paid with change carries these; every other invoice has zero here.
    amountReceived: { usd: r2((inv.amountReceived && inv.amountReceived.usd) || 0), kz: r2((inv.amountReceived && inv.amountReceived.kz) || 0) },
    change: { usd: r2((inv.change && inv.change.usd) || 0), kz: r2((inv.change && inv.change.kz) || 0) },
    returned: { usd: r2(returned.usd || 0), kz: r2(returned.kz || 0) },
    status: STATUS[status],
    rawStatus: inv.status,
    // Who wrote the invoice. Older rows created before this field existed have no attribution.
    createdBy: inv.createdBy && (inv.createdBy._id || inv.createdBy)
      ? { id: String(inv.createdBy._id || inv.createdBy), name: inv.createdBy.fullName || '' }
      : null,
    cancelReason: inv.cancelReason || '',
    cancelledAt: inv.cancelledAt || null,
    notes: inv.notes || '',
  };
}

// { invoiceId: { usd, kz } } of returned value for the given invoices
async function returnedMap(ids) {
  const out = {};
  if (!ids.length) return out;
  const rows = await ReturnInvoice.aggregate([
    { $match: { invoiceId: { $in: ids }, status: { $ne: 'CANCELLED' } } },
    { $group: { _id: '$invoiceId', usd: { $sum: '$totals.usd' }, kz: { $sum: '$totals.kz' } } },
  ]);
  for (const r of rows) out[String(r._id)] = { usd: r.usd, kz: r.kz };
  return out;
}

const itemDto = (i) => ({
  productId: String(i.productId), sku: i.skuSnapshot, name: i.nameSnapshot,
  quantity: i.quantity, unitPrice: i.unitPrice, discountPercent: i.discountPercent || 0,
  currency: i.currency, lineTotal: i.lineTotal,
});
const paymentDto = (p) => ({
  id: String(p._id), number: p.number, cashboxId: String(p.cashboxId), date: day(p.date),
  amount: p.originalAmount, currency: p.paymentCurrency,
  settled: p.settledAmount, settledCurrency: p.invoiceCurrency, notes: p.notes || '',
});

// GET /api/invoices?search=&status=paid|unpaid|partial|cancelled&type=&customerId=&from=&to=
async function list(req, res, next) {
  try {
    const { search, status, type, customerId, from, to, overdue } = req.query;
    const q = {};
    const s = String(status || '').toUpperCase();
    const wantStatus = ['PAID', 'UNPAID', 'PARTIAL', 'CANCELLED', 'RETURNED'].includes(s) ? STATUS[s] : null;
    const t = String(type || '').toUpperCase();
    if (['CASH', 'CREDIT', 'WHOLESALE', 'MIXED'].includes(t)) q.type = t;
    if (customerId && validId(customerId)) q.customerId = customerId;
    if (from || to) {
      q.date = {};
      if (from && !isNaN(new Date(from))) q.date.$gte = new Date(from);
      if (to && !isNaN(new Date(to))) q.date.$lte = new Date(to);
    }
    if (search) {
      const rx = new RegExp(esc(search), 'i');
      q.$or = [{ number: rx }, { customerNameSnapshot: rx }];
    }
    const rows = await Invoice.find(q).sort({ date: -1, createdAt: -1 }).populate('createdBy', 'fullName').lean();
    const ret = await returnedMap(rows.map((r) => r._id));
    let data = rows.map((r) => toDto(r, ret[String(r._id)]));
    if (wantStatus) data = data.filter((d) => d.status === wantStatus);
    if (overdue === 'true') data = data.filter((d) => d.overdue);
    res.json({ success: true, total: data.length, data });
  } catch (e) { next(e); }
}

// GET /api/invoices/:id -> invoice + items + payments (the detail screen)
async function getOne(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid invoice id.');
    const inv = await Invoice.findById(req.params.id).populate('createdBy', 'fullName').lean();
    if (!inv) return fail(res, 404, 'Invoice not found.');
    const [items, pays] = await Promise.all([
      InvoiceItem.find({ invoiceId: inv._id }).lean(),
      Payment.find({ invoiceId: inv._id }).sort({ date: 1 }).lean(),
    ]);
    // How much of each product can still come back ("Return items" button).
    const returned = await getReturnedQtyByProduct(inv._id);
    const itemsOut = items.map((i) => ({
      ...itemDto(i),
      returnedQty: returned[String(i.productId)] || 0,
    }));
    const soldByProduct = {};
    for (const i of items) soldByProduct[String(i.productId)] = (soldByProduct[String(i.productId)] || 0) + i.quantity;
    for (const o of itemsOut) {
      o.returnableQty = Math.max(0, +(soldByProduct[o.productId] - o.returnedQty).toFixed(6));
    }
    const ret = await returnedMap([inv._id]);
    res.json({ success: true, data: { ...toDto(inv, ret[String(inv._id)]), items: itemsOut, payments: pays.map(paymentDto) } });
  } catch (e) { next(e); }
}

// GET /api/invoices/:id/export?format=pdf|xlsx&lang=ar|en   (same permission as reading the invoice)
// Both currencies are shown separately, nothing is converted.
async function exportOne(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid invoice id.');
    const inv = await Invoice.findById(req.params.id).lean();
    if (!inv) return fail(res, 404, 'Invoice not found.');
    const [items, pays, wh, maker] = await Promise.all([
      InvoiceItem.find({ invoiceId: inv._id }).lean(),
      Payment.find({ invoiceId: inv._id }).sort({ date: 1 }).lean(),
      inv.warehouseId ? Warehouse.findById(inv.warehouseId).select('name').lean() : null,
      inv.createdBy ? User.findById(inv.createdBy).select('fullName').lean() : null,
    ]);
    const ret = await returnedMap([inv._id]);
    const d = toDto(inv, ret[String(inv._id)]);
    const wantLang = String((req.query && req.query.lang) || '').toLowerCase() === 'ar' ? 'ar' : 'en';
    // The QR on the page carries the signed link from 0037, minted here so the printed page opens the invoice.
    // ?qr=0 prints without it. A PDF opened through such a link never mints another one.
    let qr = '';
    const isPdf = String((req.query && req.query.format) || 'pdf').toLowerCase() === 'pdf';
    if (isPdf && String((req.query && req.query.qr) || '1') !== '0' && typeof req.get === 'function') {
      const { mintShareUrl } = require('../shares/shares.controller');
      const minted = await mintShareUrl({ req, type: 'INVOICE', id: String(inv._id), number: d.number, lang: wantLang, user: req.user });
      qr = minted.url;
    }
    const money = (amount, cur) => (String(cur).toUpperCase() === 'USD' ? { usd: amount, kz: 0 } : { usd: 0, kz: amount });
    // The money the discounts took off, per currency, so the page shows it before the total.
    const discountTotals = items.reduce((acc, i) => {
      if (!i.discountPercent) return acc;
      const gross = Number(i.quantity) * Number(i.unitPrice);
      const off = gross - Number(i.lineTotal);
      if (String(i.currency).toUpperCase() === 'USD') acc.usd += off; else acc.kz += off;
      return acc;
    }, { usd: 0, kz: 0 });
    discountTotals.usd = Math.round(discountTotals.usd * 100) / 100;
    discountTotals.kz = Math.round(discountTotals.kz * 100) / 100;
    return await sendExport(req, res, (lang, L) => ({
      fileName: 'Invoice',
      title: L('invoice'),
      number: d.number,
      status: d.status,
      meta: [
        [L('customer'), d.customer || ''],
        [L('date'), d.date],
        [L('type'), d.type],
        [L('dueDate'), d.dueDate || ''],
        [L('warehouse'), wh ? wh.name : ''],
      ],
      tables: [
        {
          heading: L('items'),
          columns: [
            { key: 'name', label: L('item'), weight: 4 },
            { key: 'qty', label: L('qty'), weight: 1, align: 'end' },
            { key: 'price', label: L('unitPrice'), weight: 2, align: 'end', kind: 'money' },
            { key: 'disc', label: L('discount'), weight: 1, align: 'end' },
            { key: 'total', label: L('lineTotal'), weight: 2, align: 'end', kind: 'money' },
          ],
          rows: items.map((i) => ({
            name: `${i.skuSnapshot ? `${i.skuSnapshot}  ` : ''}${i.nameSnapshot || ''}`,
            qty: i.quantity,
            price: money(i.unitPrice, i.currency),
            disc: i.discountPercent ? `${num(i.discountPercent)}%` : '-',
            total: money(i.lineTotal, i.currency),
          })),
        },
        ...(pays.length ? [{
          heading: L('payments'),
          columns: [
            { key: 'date', label: L('date'), weight: 2 },
            { key: 'number', label: L('number'), weight: 2 },
            { key: 'amount', label: L('amount'), weight: 2, align: 'end', kind: 'money' },
          ],
          rows: pays.map((p) => ({ date: day(p.date), number: p.number, amount: money(p.originalAmount, p.paymentCurrency) })),
        }] : []),
      ],
      totals: [
        // What the discounts took off, per currency, before the total the customer pays.
        ...(discountTotals.usd || discountTotals.kz ? [{ label: L('discount'), ...discountTotals }] : []),
        { label: L('total'), bold: true, ...d.total },
        { label: L('collected'), ...d.collected },
        { label: L('open'), bold: true, ...d.open },
        ...((d.returned.usd || d.returned.kz) ? [{ label: L('returned'), ...d.returned }] : []),
        ...((d.amountReceived.usd || d.amountReceived.kz) ? [{ label: L('received'), ...d.amountReceived }] : []),
        ...((d.change.usd || d.change.kz) ? [{ label: L('change'), ...d.change }] : []),
      ],
      // One line per currency: the two are never added together and never converted.
      words: [
        ...(d.total.usd ? [amountInWords(d.total.usd, 'USD', lang)] : []),
        ...(d.total.kz ? [amountInWords(d.total.kz, 'Kz', lang)] : []),
      ],
      signature: maker ? maker.fullName : '',
      qr,
      notes: d.notes,
    }));
  } catch (e) { return next(e); }
}

// POST /api/invoices
// body: { customerId?, isWalkIn?, type?, priceList?, items:[{productId, quantity, unitPrice?}],
//         payments?:[{cashboxId, amount, currency?}], notes?, date? }
// Walk-in (no customerId) must be paid in full. A custom unitPrice is decided by the
// user's role only (never by anything in the request body).
async function create(req, res, next) {
  try {
    const b = req.body || {};
    if (b.customerId && !validId(b.customerId)) return fail(res, 400, 'Invalid customerId.');
    if (!Array.isArray(b.items) || b.items.length === 0) return fail(res, 400, 'Invoice must contain at least one item.');
    for (const it of b.items) {
      if (!it || !validId(it.productId)) return fail(res, 400, 'Each item needs a valid productId.');
      if (!(Number(it.quantity) > 0)) return fail(res, 400, 'Each item needs a quantity greater than zero.');
    }
    let amountReceived = null;
    if (b.amountReceived !== undefined && b.amountReceived !== null) {
      const r = b.amountReceived;
      if (typeof r !== 'object' || Array.isArray(r)) return fail(res, 400, 'amountReceived must be { usd, kz }.');
      const usd = Number(r.usd || 0);
      const kz = Number(r.kz || 0);
      if (!Number.isFinite(usd) || !Number.isFinite(kz) || usd < 0 || kz < 0) return fail(res, 400, 'amountReceived must be a non-negative number per currency.');
      amountReceived = { usd, kz };
    }
    const payments = Array.isArray(b.payments) ? b.payments : [];
    for (const p of payments) {
      if (!p || !validId(p.cashboxId)) return fail(res, 400, 'Each payment needs a valid cashboxId.');
    }
    const date = b.date && !isNaN(new Date(b.date)) ? new Date(b.date) : new Date();
    let dueDate = null;
    if (b.dueDate !== undefined && b.dueDate !== null && b.dueDate !== '') {
      if (isNaN(new Date(b.dueDate))) return fail(res, 400, 'Invalid dueDate.');
      dueDate = new Date(b.dueDate);
      if (startOfDay(dueDate) < startOfDay(date)) return fail(res, 400, 'dueDate cannot be before the invoice date.');
    }
    await assertWarehouseAccessOrDefault(req.user, b.warehouseId || null);
    const out = await createInvoice({
      warehouseId: b.warehouseId || null,
      customerId: b.customerId || null,
      isWalkIn: !b.customerId || b.isWalkIn === true,
      type: String(b.type || 'CASH').toUpperCase(),
      priceList: b.priceList || null,
      items: b.items,
      payments,
      amountReceived,
      notes: b.notes || '',
      performedBy: req.user._id,
      date,
      dueDate,
      userRole: req.user.role,
    });
    res.status(201).json({
      success: true,
      data: { ...toDto(out.invoice), items: out.items.map(itemDto), payments: out.payments.map(paymentDto) },
    });
  } catch (e) { next(e); }
}

// POST /api/invoices/:id/cancel  body: { reason? }
async function cancel(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid invoice id.');
    const out = await cancelInvoice({
      invoiceId: req.params.id,
      reason: (req.body || {}).reason || '',
      performedBy: req.user._id,
    });
    res.json({ success: true, data: toDto(out.invoice) });
  } catch (e) { next(e); }
}

// ---- Drafts: saved invoices that are not posted yet ----
async function cleanDraft(b, user) {
  if (b.warehouseId && !validId(b.warehouseId)) throw httpErr(400, 'Invalid warehouseId.');
  if (b.warehouseId && !(await Warehouse.exists({ _id: b.warehouseId }))) throw httpErr(404, 'Warehouse not found.');
  await assertWarehouseAccessOrDefault(user, b.warehouseId || null);
  if (b.customerId && !validId(b.customerId)) throw httpErr(400, 'Invalid customerId.');
  if (!Array.isArray(b.items) || b.items.length === 0) throw httpErr(400, 'A draft needs at least one item.');
  const type = String(b.type || 'CASH').toUpperCase();
  if (!['CASH', 'CREDIT', 'WHOLESALE', 'MIXED'].includes(type)) throw httpErr(400, 'Invalid invoice type.');
  if (!b.customerId && type === 'CREDIT') throw httpErr(400, 'CREDIT invoices are not allowed for walk-in (unregistered) customers.');
  if (b.customerId) {
    const c = await Customer.findById(b.customerId).lean();
    if (!c) throw httpErr(404, 'Customer not found.');
    if (c.isActive === false) throw httpErr(400, `Customer "${c.name}" is inactive.`);
  }
  const items = [];
  for (const it of b.items) {
    if (!it || !validId(it.productId)) throw httpErr(400, 'Each item needs a valid productId.');
    if (!(Number(it.quantity) > 0)) throw httpErr(400, 'Each item needs a quantity greater than zero.');
    if (!(await Product.exists({ _id: it.productId }))) throw httpErr(404, `Product not found: ${it.productId}`);
    const hasPrice = it.unitPrice !== undefined && it.unitPrice !== null;
    // Same rule as a real invoice: a custom price is decided by the saver's role only.
    if (hasPrice && !canOverridePrice(user.role)) throw httpErr(403, 'Custom unitPrice is not permitted for your role.');
    if (hasPrice && !(Number(it.unitPrice) >= 0)) throw httpErr(400, 'unitPrice cannot be negative.');
    // A line discount is a price concession too, so it follows the same rule as a custom price.
    const hasDiscount = it.discountPercent !== undefined && it.discountPercent !== null && it.discountPercent !== '';
    if (hasDiscount && !(Number(it.discountPercent) >= 0 && Number(it.discountPercent) <= 100)) throw httpErr(400, 'discountPercent must be between 0 and 100.');
    if (hasDiscount && Number(it.discountPercent) > 0 && !canOverridePrice(user.role)) throw httpErr(403, 'A line discount is not permitted for your role.');
    items.push({ productId: it.productId, quantity: Number(it.quantity), unitPrice: hasPrice ? Number(it.unitPrice) : null, discountPercent: hasDiscount ? Number(it.discountPercent) : 0 });
  }
  const out = { warehouseId: b.warehouseId || null, customerId: b.customerId || null, type, priceList: b.priceList || null, items, notes: String(b.notes || '') };
  for (const k of ['date', 'dueDate']) {
    if (b[k] === undefined || b[k] === null || b[k] === '') { out[k] = null; continue; }
    if (isNaN(new Date(b[k]))) throw httpErr(400, `Invalid ${k}.`);
    out[k] = new Date(b[k]);
  }
  if (out.date && out.dueDate && startOfDay(out.dueDate) < startOfDay(out.date)) throw httpErr(400, 'dueDate cannot be before the invoice date.');
  return out;
}

const draftDto = (d) => ({
  ...baseDto(d),
  warehouseId: d.warehouseId ? String(d.warehouseId) : null,
  customerId: d.customerId ? String(d.customerId) : null,
  type: d.type,
  priceList: d.priceList || null,
  date: day(d.date) || null,
  dueDate: day(d.dueDate) || null,
  notes: d.notes || '',
  items: (d.items || []).map((i) => ({ productId: String(i.productId), quantity: i.quantity, unitPrice: i.unitPrice === undefined ? null : i.unitPrice })),
});

const drafts = makeDraftHandlers({
  Model: InvoiceDraft,
  label: 'Invoice',
  clean: cleanDraft,
  toDto: draftDto,
  // body: { payments?, date?, dueDate? }. Everything is checked again now, by the normal invoice service.
  async post(d, body, user) {
    const payments = Array.isArray(body.payments) ? body.payments : [];
    for (const p of payments) if (!p || !validId(p.cashboxId)) throw httpErr(400, 'Each payment needs a valid cashboxId.');
    const date = body.date && !isNaN(new Date(body.date)) ? new Date(body.date) : (d.date || new Date());
    const dueDate = body.dueDate && !isNaN(new Date(body.dueDate)) ? new Date(body.dueDate) : (d.dueDate || null);
    await assertWarehouseAccessOrDefault(user, d.warehouseId || null);
    const out = await createInvoice({
      warehouseId: d.warehouseId || null,
      customerId: d.customerId ? String(d.customerId) : null,
      isWalkIn: !d.customerId,
      type: d.type,
      priceList: d.priceList,
      items: d.items.map((i) => ({ productId: i.productId, quantity: i.quantity, ...(i.unitPrice !== null && i.unitPrice !== undefined ? { unitPrice: i.unitPrice } : {}) })),
      payments,
      notes: d.notes,
      performedBy: user._id,
      date,
      dueDate,
      userRole: user.role,
    });
    return {
      documentId: out.invoice._id,
      document: { ...toDto(out.invoice), items: out.items.map(itemDto), payments: out.payments.map(paymentDto) },
    };
  },
});

module.exports = { list, getOne, exportOne, create, cancel, toDto, returnedMap, drafts };
