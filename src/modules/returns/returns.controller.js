const mongoose = require('mongoose');
const ReturnInvoice = require('./returnInvoice');
const { createReturnInvoice, cancelReturnInvoice } = require('./returns.service');
const ReturnDraft = require('./returnDraft');
const Warehouse = require('../warehouses/warehouse');
const Invoice = require('../invoices/invoice');
const Customer = require('../customers/customer');
const Product = require('../inventory/product');
const Cashbox = require('../treasury/cashbox');
const { assertWarehouseAccessOrDefault } = require('../warehouses/warehouses.core');
const { canOverridePrice } = require('../../shared/utils/pricePermission');
const { makeDraftHandlers, baseDto, httpErr } = require('../../shared/utils/drafts');
const { getNextSequence } = require('../../shared/services/sequence.service');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');

// Money is always { usd, kz }, never added together.
function toDto(r, withItems = false) {
  const dto = {
    id: String(r._id),
    number: r.number,
    warehouseId: r.warehouseId ? String(r.warehouseId) : null,
    invoiceId: r.invoiceId ? String(r.invoiceId) : null,
    invoiceNumber: r.invoiceNumber || '',
    customerId: r.customerId ? String(r.customerId) : null,
    customer: r.customerNameSnapshot,
    walkIn: !r.customerId,
    date: day(r.date),
    total: { usd: r.totals.usd, kz: r.totals.kz },
    refunded: { usd: r.refundedAmount.usd, kz: r.refundedAmount.kz },
    credited: { usd: r.creditedAmount.usd, kz: r.creditedAmount.kz },
    reason: r.reason || '',
    status: r.status || 'POSTED',
    cancelReason: r.cancelReason || '',
    cancelledAt: r.cancelledAt || null,
    itemsCount: (r.items || []).length,
  };
  if (withItems) {
    dto.items = (r.items || []).map((i) => ({
      productId: String(i.productId), sku: i.skuSnapshot, name: i.nameSnapshot,
      quantity: i.quantity, unitPrice: i.unitPrice, discountPercent: i.discountPercent || 0,
      currency: i.currency, lineTotal: i.lineTotal, stockBucket: i.stockBucket,
    }));
  }
  return dto;
}

// The saved drafts that belong in the returns list beside the posted returns: same period, same search,
// never one that is posted or thrown away. A draft carries no money yet, so its totals read zero.
async function draftsForList(q, st, search, from, to) {
  if (st === 'POSTED' || st === 'CANCELLED') return [];
  const dq = { status: 'DRAFT' };
  if (q.customerId) dq.customerId = q.customerId;
  if (q.invoiceId) dq.invoiceId = q.invoiceId;
  const rows = await ReturnDraft.find(dq).sort({ updatedAt: -1 }).lean();
  if (!rows.length) return [];
  const ids = [...new Set(rows.map((r) => (r.customerId ? String(r.customerId) : '')).filter(Boolean))];
  const customers = ids.length ? await Customer.find({ _id: { $in: ids } }).select('name').lean() : [];
  const nameById = {};
  for (const c of customers) nameById[String(c._id)] = c.name;
  const rx = search ? new RegExp(esc(search), 'i') : null;
  const fromT = from && !isNaN(new Date(from)) ? new Date(from).getTime() : null;
  const toT = to && !isNaN(new Date(to)) ? new Date(to).getTime() : null;
  const out = [];
  for (const d of rows) {
    const when = d.date || d.createdAt;
    const t = when ? new Date(when).getTime() : 0;
    if (fromT !== null && t < fromT) continue;
    if (toT !== null && t > toT) continue;
    const customer = d.customerId ? (nameById[String(d.customerId)] || '') : '';
    if (rx && !(rx.test(d.number || '') || (customer && rx.test(customer)))) continue;
    out.push({
      id: String(d._id),
      number: d.number || null,
      isDraft: true,
      warehouseId: d.warehouseId ? String(d.warehouseId) : null,
      invoiceId: d.invoiceId ? String(d.invoiceId) : null,
      invoiceNumber: '',
      customerId: d.customerId ? String(d.customerId) : null,
      customer: d.customerId ? customer : 'Walk-in Customer',
      walkIn: !d.customerId,
      date: day(when),
      total: { usd: 0, kz: 0 },
      refunded: { usd: 0, kz: 0 },
      credited: { usd: 0, kz: 0 },
      reason: d.reason || '',
      status: 'DRAFT',
      cancelReason: '',
      cancelledAt: null,
      itemsCount: (d.items || []).length,
    });
  }
  return out;
}

// GET /api/returns?search=&customerId=&invoiceId=&from=&to=
async function list(req, res, next) {
  try {
    const { search, customerId, invoiceId, from, to, status } = req.query;
    const q = {};
    const st = String(status || '').toUpperCase();
    if (st === 'POSTED') q.status = { $ne: 'CANCELLED' };
    if (st === 'CANCELLED') q.status = 'CANCELLED';
    // No posted return has the status DRAFT, so this leaves only the saved drafts in the answer.
    if (st === 'DRAFT') q.status = 'DRAFT';
    if (customerId && validId(customerId)) q.customerId = customerId;
    if (invoiceId && validId(invoiceId)) q.invoiceId = invoiceId;
    if (from || to) {
      q.date = {};
      if (from && !isNaN(new Date(from))) q.date.$gte = new Date(from);
      if (to && !isNaN(new Date(to))) q.date.$lte = new Date(to);
    }
    if (search) {
      const rx = new RegExp(esc(search), 'i');
      q.$or = [{ number: rx }, { customerNameSnapshot: rx }, { invoiceNumber: rx }];
    }
    const rows = await ReturnInvoice.find(q).sort({ date: -1, createdAt: -1 }).lean();
    // A saved draft is a return in the making and the list shows it with its number and the status Draft.
    // It still has no stock, balance or cashbox effect; only posting does that.
    const drafts = await draftsForList(q, st, search, from, to);
    const all = [...rows.map((r) => toDto(r)), ...drafts].sort((a, b) => String(b.date).localeCompare(String(a.date)));
    res.json({ success: true, total: all.length, data: all });
  } catch (e) { next(e); }
}

async function getOne(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid return id.');
    const r = await ReturnInvoice.findById(req.params.id).lean();
    if (!r) return fail(res, 404, 'Return not found.');
    res.json({ success: true, data: toDto(r, true) });
  } catch (e) { next(e); }
}

// POST /api/returns
// body: { invoiceId?, customerId?, items:[{productId, quantity, stockBucket?}],
//         refunds?:[{cashboxId, amount, currency?, notes?}], reason? }
// With invoiceId: price and customer come from the invoice and quantity is capped at what is
// still returnable. Without it (standalone), customerId and price list apply as before.
// No currency conversion: a refund must be paid from a cashbox in the currency being refunded.
async function create(req, res, next) {
  try {
    const b = req.body || {};
    if (b.invoiceId && !validId(b.invoiceId)) return fail(res, 400, 'Invalid invoiceId.');
    if (b.customerId && !validId(b.customerId)) return fail(res, 400, 'Invalid customerId.');
    if (!Array.isArray(b.items) || b.items.length === 0) return fail(res, 400, 'Return must contain at least one item.');
    for (const it of b.items) {
      if (!it || !validId(it.productId)) return fail(res, 400, 'Each item needs a valid productId.');
      if (!(Number(it.quantity) > 0)) return fail(res, 400, 'Each item needs a quantity greater than zero.');
    }
    const refunds = Array.isArray(b.refunds) ? b.refunds : [];
    for (const r of refunds) {
      if (!r || !validId(r.cashboxId)) return fail(res, 400, 'Each refund needs a valid cashboxId.');
      if (r.exchangeRate !== undefined && r.exchangeRate !== null) {
        return fail(res, 400, 'Exchange rate is not allowed on returns.');
      }
    }
    const date = b.date && !isNaN(new Date(b.date)) ? new Date(b.date) : new Date();
    await assertWarehouseAccessOrDefault(req.user, b.warehouseId || null);
    const out = await createReturnInvoice({
      warehouseId: b.warehouseId || null,
      invoiceId: b.invoiceId || null,
      customerId: b.customerId || null,
      priceList: b.priceList || null,
      items: b.items.map((i) => ({
        productId: i.productId, quantity: i.quantity, stockBucket: i.stockBucket,
        unitPrice: i.unitPrice, // refused for invoice returns; role-only for standalone
      })),
      refunds: refunds.map((r) => ({ cashboxId: r.cashboxId, amount: r.amount, currency: r.currency, notes: r.notes })),
      reason: b.reason || '',
      performedBy: req.user._id,
      date,
      userRole: req.user.role,
    });
    res.status(201).json({ success: true, data: toDto(out.returnInvoice, true) });
  } catch (e) { next(e); }
}

// POST /api/returns/:id/cancel  body: { reason? }
async function cancel(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid return id.');
    const out = await cancelReturnInvoice({
      returnId: req.params.id,
      reason: (req.body || {}).reason || '',
      performedBy: req.user._id,
    });
    res.json({ success: true, data: toDto(out.returnInvoice, true) });
  } catch (e) { next(e); }
}

// ---- Drafts: saved returns that are not posted yet ----
async function cleanDraft(b, user) {
  if (b.warehouseId && !validId(b.warehouseId)) throw httpErr(400, 'Invalid warehouseId.');
  if (b.warehouseId && !(await Warehouse.exists({ _id: b.warehouseId }))) throw httpErr(404, 'Warehouse not found.');
  if (b.warehouseId) await assertWarehouseAccessOrDefault(user, b.warehouseId);
  if (b.invoiceId && !validId(b.invoiceId)) throw httpErr(400, 'Invalid invoiceId.');
  if (b.customerId && !validId(b.customerId)) throw httpErr(400, 'Invalid customerId.');
  if (!Array.isArray(b.items) || b.items.length === 0) throw httpErr(400, 'A draft needs at least one item.');
  if (b.invoiceId && !(await Invoice.exists({ _id: b.invoiceId }))) throw httpErr(404, 'Invoice not found.');
  if (b.customerId && !(await Customer.exists({ _id: b.customerId }))) throw httpErr(404, 'Customer not found.');
  const items = [];
  for (const it of b.items) {
    if (!it || !validId(it.productId)) throw httpErr(400, 'Each item needs a valid productId.');
    if (!(Number(it.quantity) > 0)) throw httpErr(400, 'Each item needs a quantity greater than zero.');
    if (!(await Product.exists({ _id: it.productId }))) throw httpErr(404, `Product not found: ${it.productId}`);
    const hasPrice = it.unitPrice !== undefined && it.unitPrice !== null;
    if (hasPrice && b.invoiceId) throw httpErr(400, 'A return from an invoice uses the invoice price; unitPrice cannot be set.');
    if (hasPrice && !canOverridePrice(user.role)) throw httpErr(403, 'Custom unitPrice is not permitted for your role.');
    items.push({
      productId: it.productId, quantity: Number(it.quantity),
      stockBucket: it.stockBucket === 'DAMAGED' ? 'DAMAGED' : 'AVAILABLE',
      unitPrice: hasPrice ? Number(it.unitPrice) : null,
    });
  }
  const refunds = [];
  for (const r of Array.isArray(b.refunds) ? b.refunds : []) {
    if (!r || !validId(r.cashboxId)) throw httpErr(400, 'Each refund needs a valid cashboxId.');
    if (r.exchangeRate !== undefined && r.exchangeRate !== null) throw httpErr(400, 'Exchange rate is not allowed on returns.');
    if (!(Number(r.amount) > 0)) throw httpErr(400, 'Refund amount must be greater than zero.');
    if (!(await Cashbox.exists({ _id: r.cashboxId }))) throw httpErr(404, 'Refund cashbox not found.');
    refunds.push({ cashboxId: r.cashboxId, amount: Number(r.amount), currency: r.currency || null, notes: String(r.notes || '') });
  }
  let date = null;
  if (b.date !== undefined && b.date !== null && b.date !== '') {
    if (isNaN(new Date(b.date))) throw httpErr(400, 'Invalid date.');
    date = new Date(b.date);
  }
  return { warehouseId: b.warehouseId || null, invoiceId: b.invoiceId || null, customerId: b.customerId || null, priceList: b.priceList || null, items, refunds, reason: String(b.reason || ''), date };
}

const draftDto = (d) => ({
  ...baseDto(d),
  number: d.number || null,
  warehouseId: d.warehouseId ? String(d.warehouseId) : null,
  invoiceId: d.invoiceId ? String(d.invoiceId) : null,
  customerId: d.customerId ? String(d.customerId) : null,
  date: day(d.date) || null,
  reason: d.reason || '',
  items: (d.items || []).map((i) => ({ productId: String(i.productId), quantity: i.quantity, stockBucket: i.stockBucket, unitPrice: i.unitPrice === undefined ? null : i.unitPrice })),
  refunds: (d.refunds || []).map((r) => ({ cashboxId: String(r.cashboxId), amount: r.amount, currency: r.currency || null, notes: r.notes || '' })),
});

const drafts = makeDraftHandlers({
  Model: ReturnDraft,
  label: 'Return',
  clean: cleanDraft,
  toDto: draftDto,
  // A return is numbered when the draft is saved, so the list can show it as a draft with its number.
  nextNumber: () => getNextSequence('RETURN', 'RET'),
  // body: { date? }. Posting runs the normal return service, with all its checks.
  async post(d, body, user) {
    const date = body.date && !isNaN(new Date(body.date)) ? new Date(body.date) : (d.date || new Date());
    if (d.warehouseId) await assertWarehouseAccessOrDefault(user, d.warehouseId);
    const out = await createReturnInvoice({
      warehouseId: d.warehouseId ? String(d.warehouseId) : null,
      invoiceId: d.invoiceId ? String(d.invoiceId) : null,
      customerId: d.customerId ? String(d.customerId) : null,
      priceList: d.priceList,
      items: d.items.map((i) => ({ productId: i.productId, quantity: i.quantity, stockBucket: i.stockBucket, ...(i.unitPrice !== null && i.unitPrice !== undefined ? { unitPrice: i.unitPrice } : {}) })),
      refunds: d.refunds.map((r) => ({ cashboxId: r.cashboxId, amount: r.amount, currency: r.currency || undefined, notes: r.notes })),
      reason: d.reason,
      performedBy: user._id,
      date,
      userRole: user.role,
      number: d.number || null,
    });
    return { documentId: out.returnInvoice._id, document: toDto(out.returnInvoice, true) };
  },
});

module.exports = { list, getOne, create, cancel, drafts };
