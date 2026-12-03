const mongoose = require('mongoose');
const ProductExchange = require('./productExchange');
const ExchangeDraft = require('./exchangeDraft');
const Warehouse = require('../warehouses/warehouse');
const Customer = require('../customers/customer');
const Product = require('../inventory/product');
const User = require('../users/user');
const { linesOf, totalsOf } = require('./exchanges.lines');
const { cleanSettlement } = require('./exchanges.settlement');
const { makeDraftHandlers, baseDto, httpErr } = require('../../shared/utils/drafts');
const { createProductExchange, cancelProductExchange } = require('./exchanges.service');
const { assertWarehouseAccessOrDefault } = require('../warehouses/warehouses.core');
const { createPendingExchange, completePendingExchange, cancelPendingExchange } = require('./exchanges.pending');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const settlementDto = (s) => (s && s.mode ? {
  mode: s.mode, direction: s.direction, amount: s.amount, currency: s.currency,
  cashboxId: s.cashboxId ? String(s.cashboxId) : null, cashbox: s.cashboxNameSnapshot || '',
  applied: !!s.applied, reversed: !!s.reversed,
} : null);

// Frontend columns: From Product = what the customer hands back (incoming to us),
// To Product = what we give the customer (outgoing from our stock).
function toDto(x) {
  return {
    id: String(x._id),
    ref: x.number,
    warehouseId: x.warehouseId ? String(x.warehouseId) : null,
    customerId: x.customerId ? String(x.customerId) : null,
    customer: x.customerNameSnapshot || '',
    fromProduct: x.incoming?.nameSnapshot || '',
    fromSku: x.incoming?.skuSnapshot || '',
    fromQty: x.incoming?.quantity || 0,
    fromBucket: x.incoming?.stockBucket || 'AVAILABLE',
    toProduct: x.outgoing?.nameSnapshot || '',
    toSku: x.outgoing?.skuSnapshot || '',
    toQty: x.outgoing?.quantity || 0,
    qty: x.outgoing?.quantity || 0,
    value: x.outgoing?.totalValue || 0,
    currency: x.outgoing?.currency || '',
    date: day(x.date),
    reason: x.reason || '',
    status: x.status === 'CANCELLED' ? 'Cancelled' : x.status === 'PENDING' ? 'Pending' : 'Completed',
    rawStatus: x.status,
    settlement: settlementDto(x.settlement),
    givenLines: linesOf(x).given,
    takenLines: linesOf(x).taken,
  };
}

// GET /api/exchanges?search=&status=pending|completed|cancelled&customerId=
async function list(req, res, next) {
  try {
    const { search, status, customerId } = req.query;
    const q = {};
    if (String(status).toLowerCase() === 'pending') q.status = 'PENDING';
    if (String(status).toLowerCase() === 'completed') q.status = 'POSTED';
    if (String(status).toLowerCase() === 'cancelled') q.status = 'CANCELLED';
    if (customerId && validId(customerId)) q.customerId = customerId;
    if (search) {
      const rx = new RegExp(esc(search), 'i');
      q.$or = [
        { number: rx }, { customerNameSnapshot: rx }, { reason: rx },
        { 'outgoing.nameSnapshot': rx }, { 'incoming.nameSnapshot': rx },
      ];
    }
    const rows = await ProductExchange.find(q).sort({ date: -1, createdAt: -1 }).lean();
    res.json({ success: true, total: rows.length, data: rows.map(toDto) });
  } catch (e) { next(e); }
}

async function getOne(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid exchange id.');
    const x = await ProductExchange.findById(req.params.id).lean();
    if (!x) return fail(res, 404, 'Exchange not found.');
    // The frame shows the two sides of the exchange and what the difference comes to, per currency.
    // USD and Kz are never added or converted here: each side keeps its own currency.
    const side = (v, cur) => (String(cur).toUpperCase() === 'USD'
      ? { usd: round2(Number(v) || 0), kz: 0 } : { usd: 0, kz: round2(Number(v) || 0) });
    const { given: givenLines, taken: takenLines } = linesOf(x);
    const takenBack = totalsOf(takenLines);
    const given = totalsOf(givenLines);
    let paidByCustomer = { usd: round2(given.usd - takenBack.usd), kz: round2(given.kz - takenBack.kz) };
    const s = x.settlement;
    // When a difference was agreed, that amount is what the customer pays (or is paid), in its own currency.
    if (s && Number(s.amount)) {
      const signed = String(s.direction || '').toUpperCase() === 'WE_PAY' ? -Number(s.amount) : Number(s.amount);
      paidByCustomer = side(signed, s.currency);
    }
    const cashboxEffect = s && s.mode === 'CASH'
      ? { cashbox: s.cashboxNameSnapshot || '', amount: Number(s.amount) || 0, currency: s.currency, direction: s.direction, applied: !!s.applied, reversed: !!s.reversed }
      : null;
    const stockEffect = [
      ...givenLines.map((l) => ({ product: l.nameSnapshot || '', qty: -Number(l.quantity || 0) })),
      ...takenLines.map((l) => ({ product: l.nameSnapshot || '', qty: Number(l.quantity || 0) })),
    ];
    // No warehouse on the exchange means the main warehouse, so the document names it instead of leaving a gap.
    const wh = x.warehouseId ? await Warehouse.findById(x.warehouseId).lean() : await Warehouse.findOne({ isDefault: true }).lean();
    const who = x.createdBy ? await User.findById(x.createdBy).lean() : null;
    res.json({
      success: true,
      data: {
        ...toDto(x), outgoing: x.outgoing, incoming: x.incoming, exchangeRate: x.exchangeRate,
        givenLines, takenLines,
        warehouse: wh ? (wh.name || '') : '',
        createdBy: who ? (who.name || who.username || '') : '',
        difference: { takenBack, given, paidByCustomer },
        cashboxEffect, stockEffect,
      },
    });
  } catch (e) { next(e); }
}

// POST /api/exchanges
// body: { customerId, fromProductId, toProductId, quantity, fromQuantity?, fromBucket?, reason, date?, exchangeRate? }
//  fromProductId = product the customer returns, toProductId = product we give
//  quantity = qty we give (also used for the returned qty unless fromQuantity is sent)
//  status = omit for PENDING (default), or "COMPLETED" to move stock immediately
//  fromBucket = AVAILABLE (default) or DAMAGED (e.g. defective unit returned)
async function create(req, res, next) {
  try {
    const b = req.body || {};
    // Multi-line exchange, the way the exchange screen is built: several given lines and several taken-back
    // lines, each with its own quantity and unit price.
    const givenIn = Array.isArray(b.givenLines) ? b.givenLines : Array.isArray(b.outgoingLines) ? b.outgoingLines : null;
    const takenIn = Array.isArray(b.takenLines) ? b.takenLines : Array.isArray(b.incomingLines) ? b.incomingLines : null;
    if (givenIn || takenIn) return await createLines(req, res, givenIn || [], takenIn || []);
    if (!b.fromProductId || !validId(b.fromProductId)) return fail(res, 400, 'Valid fromProductId is required.');
    if (!b.toProductId || !validId(b.toProductId)) return fail(res, 400, 'Valid toProductId is required.');
    if (b.customerId && !validId(b.customerId)) return fail(res, 400, 'Invalid customerId.');
    const qty = Number(b.quantity);
    if (!qty || qty <= 0) return fail(res, 400, 'quantity must be greater than zero.');
    const fromQty = b.fromQuantity ? Number(b.fromQuantity) : qty;

    await assertWarehouseAccessOrDefault(req.user, b.warehouseId || null);
    const args = {
      warehouseId: b.warehouseId || null,
      customerId: b.customerId || null,
      outgoing: { productId: b.toProductId, quantity: qty, stockBucket: 'AVAILABLE' },
      incoming: { productId: b.fromProductId, quantity: fromQty, stockBucket: b.fromBucket || 'AVAILABLE' },
      exchangeRate: b.exchangeRate || null,
      settlement: b.settlement || null,
      reason: b.reason || '',
      performedBy: req.user?._id || null,
      date: b.date ? new Date(b.date) : new Date(),
    };
    // default: PENDING (no stock movement). Send status:"COMPLETED" to move stock immediately.
    const immediate = String(b.status || '').toUpperCase() === 'COMPLETED';
    const { exchange } = immediate ? await createProductExchange(args) : await createPendingExchange(args);
    res.status(201).json({ success: true, data: toDto(exchange.toObject ? exchange.toObject() : exchange) });
  } catch (e) { next(e); }
}

// POST /api/exchanges with lines
// body: { customerId, givenLines:[{productId, quantity, unitPrice?}], takenLines:[{productId, quantity, unitPrice?, stockBucket?}],
//         warehouseId?, reason?, date?, settlement?, status? }
async function createLines(req, res, givenIn, takenIn) {
  const b = req.body || {};
  if (!givenIn.length || !takenIn.length) return fail(res, 400, 'An exchange needs at least one given line and one taken-back line.');
  const line = (l) => {
    if (!l || !validId(l.productId)) throw httpErr(400, 'Every line needs a valid productId.');
    if (!(Number(l.quantity) > 0)) throw httpErr(400, 'Every line needs a quantity greater than zero.');
    const bucket = String(l.stockBucket || l.fromBucket || 'AVAILABLE').toUpperCase();
    if (!['AVAILABLE', 'DAMAGED'].includes(bucket)) throw httpErr(400, 'stockBucket must be AVAILABLE or DAMAGED.');
    return { productId: l.productId, quantity: Number(l.quantity), stockBucket: bucket, unitPrice: l.unitPrice === undefined ? null : l.unitPrice };
  };
  if (b.customerId && !validId(b.customerId)) return fail(res, 400, 'Invalid customerId.');
  await assertWarehouseAccessOrDefault(req.user, b.warehouseId || null);
  const args = {
    warehouseId: b.warehouseId || null,
    customerId: b.customerId || null,
    outgoingLines: givenIn.map(line),
    incomingLines: takenIn.map(line),
    exchangeRate: b.exchangeRate || null,
    settlement: b.settlement || null,
    reason: b.reason || '',
    performedBy: req.user?._id || null,
    date: b.date ? new Date(b.date) : new Date(),
  };
  const immediate = String(b.status || '').toUpperCase() === 'COMPLETED';
  const created = await createPendingExchange(args);
  const exchange = immediate
    ? (await completePendingExchange({ exchangeId: created.exchange._id, performedBy: args.performedBy, date: args.date })).exchange
    : created.exchange;
  return res.status(201).json({ success: true, data: toDto(exchange.toObject ? exchange.toObject() : exchange) });
}

// ---- Drafts: saved exchanges that are not posted yet ----
async function cleanDraft(b, user) {
  if (b.warehouseId && !validId(b.warehouseId)) throw httpErr(400, 'Invalid warehouseId.');
  // A draft with lines: the lines are kept whole, and the single from/to fields are filled from the first line
  // of each side so the draft stays readable the old way too.
  const givenIn = Array.isArray(b.givenLines) ? b.givenLines : Array.isArray(b.outgoingLines) ? b.outgoingLines : null;
  const takenIn = Array.isArray(b.takenLines) ? b.takenLines : Array.isArray(b.incomingLines) ? b.incomingLines : null;
  if (givenIn || takenIn) return await cleanDraftLines(b, user, givenIn || [], takenIn || []);
  if (b.warehouseId && !(await Warehouse.exists({ _id: b.warehouseId }))) throw httpErr(404, 'Warehouse not found.');
  if (user) await assertWarehouseAccessOrDefault(user, b.warehouseId || null);
  if (!validId(b.fromProductId)) throw httpErr(400, 'Valid fromProductId is required.');
  if (!validId(b.toProductId)) throw httpErr(400, 'Valid toProductId is required.');
  if (b.customerId && !validId(b.customerId)) throw httpErr(400, 'Invalid customerId.');
  const qty = Number(b.quantity);
  if (!(qty > 0)) throw httpErr(400, 'quantity must be greater than zero.');
  const fromQty = b.fromQuantity ? Number(b.fromQuantity) : null;
  if (fromQty !== null && !(fromQty > 0)) throw httpErr(400, 'fromQuantity must be greater than zero.');
  if (!(await Product.exists({ _id: b.fromProductId })) || !(await Product.exists({ _id: b.toProductId }))) throw httpErr(404, 'Product not found.');
  if (b.customerId && !(await Customer.exists({ _id: b.customerId }))) throw httpErr(404, 'Customer not found.');
  const bucket = String(b.fromBucket || 'AVAILABLE').toUpperCase();
  if (!['AVAILABLE', 'DAMAGED'].includes(bucket)) throw httpErr(400, 'fromBucket must be AVAILABLE or DAMAGED.');
  const settlement = cleanSettlement(b.settlement, { customerId: b.customerId || null });
  let date = null;
  if (b.date !== undefined && b.date !== null && b.date !== '') {
    if (isNaN(new Date(b.date))) throw httpErr(400, 'Invalid date.');
    date = new Date(b.date);
  }
  return {
    warehouseId: b.warehouseId || null,
    customerId: b.customerId || null, fromProductId: b.fromProductId, toProductId: b.toProductId, quantity: qty,
    fromQuantity: fromQty, fromBucket: bucket, exchangeRate: b.exchangeRate ? Number(b.exchangeRate) : null,
    settlement, reason: String(b.reason || ''), date,
  };
}

// The line form of a draft. Same checks as a posted exchange line.
async function cleanDraftLines(b, user, givenIn, takenIn) {
  if (b.warehouseId && !validId(b.warehouseId)) throw httpErr(400, 'Invalid warehouseId.');
  if (b.warehouseId && !(await Warehouse.exists({ _id: b.warehouseId }))) throw httpErr(404, 'Warehouse not found.');
  if (user) await assertWarehouseAccessOrDefault(user, b.warehouseId || null);
  if (!givenIn.length || !takenIn.length) throw httpErr(400, 'A draft needs at least one given line and one taken-back line.');
  const line = (l) => {
    if (!l || !validId(l.productId)) throw httpErr(400, 'Every line needs a valid productId.');
    if (!(Number(l.quantity) > 0)) throw httpErr(400, 'Every line needs a quantity greater than zero.');
    const bucket = String(l.stockBucket || l.fromBucket || 'AVAILABLE').toUpperCase();
    if (!['AVAILABLE', 'DAMAGED'].includes(bucket)) throw httpErr(400, 'stockBucket must be AVAILABLE or DAMAGED.');
    return { productId: l.productId, quantity: Number(l.quantity), unitPrice: l.unitPrice === undefined ? null : l.unitPrice, stockBucket: bucket };
  };
  const given = givenIn.map(line);
  const taken = takenIn.map(line);
  const ids = [...given, ...taken].map((l) => l.productId);
  const found = await Product.countDocuments({ _id: { $in: ids } });
  if (found !== new Set(ids.map(String)).size) throw httpErr(404, 'Product not found.');
  if (b.customerId) {
    if (!validId(b.customerId)) throw httpErr(400, 'Invalid customerId.');
    if (!(await Customer.exists({ _id: b.customerId }))) throw httpErr(404, 'Customer not found.');
  }
  const settlement = cleanSettlement(b.settlement, { customerId: b.customerId || null });
  let date = null;
  if (b.date !== undefined && b.date !== null && b.date !== '') {
    if (isNaN(new Date(b.date))) throw httpErr(400, 'Invalid date.');
    date = new Date(b.date);
  }
  return {
    warehouseId: b.warehouseId || null,
    customerId: b.customerId || null,
    fromProductId: taken[0].productId, toProductId: given[0].productId,
    quantity: given[0].quantity, fromQuantity: taken[0].quantity, fromBucket: taken[0].stockBucket,
    givenLines: given, takenLines: taken,
    exchangeRate: b.exchangeRate ? Number(b.exchangeRate) : null,
    settlement, reason: String(b.reason || ''), date,
  };
}

const draftDto = (d) => ({
  ...baseDto(d),
  warehouseId: d.warehouseId ? String(d.warehouseId) : null,
  customerId: d.customerId ? String(d.customerId) : null,
  fromProductId: String(d.fromProductId), toProductId: String(d.toProductId),
  quantity: d.quantity, fromQuantity: d.fromQuantity || d.quantity, fromBucket: d.fromBucket,
  exchangeRate: d.exchangeRate || null,
  settlement: settlementDto(d.settlement),
  date: day(d.date) || null,
  reason: d.reason || '',
  givenLines: (d.givenLines || []).map((l) => ({ productId: String(l.productId), quantity: l.quantity, unitPrice: l.unitPrice === null || l.unitPrice === undefined ? null : l.unitPrice, stockBucket: l.stockBucket })),
  takenLines: (d.takenLines || []).map((l) => ({ productId: String(l.productId), quantity: l.quantity, unitPrice: l.unitPrice === null || l.unitPrice === undefined ? null : l.unitPrice, stockBucket: l.stockBucket })),
});

const drafts = makeDraftHandlers({
  Model: ExchangeDraft,
  label: 'Exchange',
  clean: cleanDraft,
  toDto: draftDto,
  // body: { complete?: true, date? }. Posting makes a real exchange (EX-...): Pending, or Completed at once with complete:true.
  async post(d, body, user) {
    const date = body.date && !isNaN(new Date(body.date)) ? new Date(body.date) : (d.date || new Date());
    await assertWarehouseAccessOrDefault(user, d.warehouseId || null);
    const hasLines = (d.givenLines && d.givenLines.length) || (d.takenLines && d.takenLines.length);
    const args = {
      warehouseId: d.warehouseId || null,
      customerId: d.customerId ? String(d.customerId) : null,
      outgoing: { productId: d.toProductId, quantity: d.quantity, stockBucket: 'AVAILABLE' },
      incoming: { productId: d.fromProductId, quantity: d.fromQuantity || d.quantity, stockBucket: d.fromBucket },
      ...(hasLines ? {
        outgoingLines: d.givenLines.map((l) => ({ productId: l.productId, quantity: l.quantity, unitPrice: l.unitPrice, stockBucket: 'AVAILABLE' })),
        incomingLines: d.takenLines.map((l) => ({ productId: l.productId, quantity: l.quantity, unitPrice: l.unitPrice, stockBucket: l.stockBucket })),
      } : {}),
      exchangeRate: d.exchangeRate || null,
      settlement: d.settlement || null,
      reason: d.reason,
      performedBy: user._id,
      date,
    };
    const { exchange } = body.complete === true ? await createProductExchange(args) : await createPendingExchange(args);
    return { documentId: exchange._id, document: toDto(exchange.toObject ? exchange.toObject() : exchange) };
  },
});

// POST /api/exchanges/:id/complete  (PENDING -> Completed, stock moves now)
async function complete(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid exchange id.');
    const cur = await ProductExchange.findById(req.params.id).select('warehouseId').lean();
    if (cur) await assertWarehouseAccessOrDefault(req.user, cur.warehouseId || null);
    const { exchange } = await completePendingExchange({
      exchangeId: req.params.id,
      performedBy: req.user?._id || null,
    });
    res.json({ success: true, data: toDto(exchange.toObject ? exchange.toObject() : exchange) });
  } catch (e) { next(e); }
}

// POST /api/exchanges/:id/cancel  body: { reason }
// Pending: just cancelled (no stock was moved). Completed: stock is restored.
async function cancel(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid exchange id.');
    const reason = (req.body && req.body.reason) || '';
    const performedBy = req.user?._id || null;
    const cur = await ProductExchange.findById(req.params.id).select('status warehouseId').lean();
    if (!cur) return fail(res, 404, 'Exchange not found.');
    await assertWarehouseAccessOrDefault(req.user, cur.warehouseId || null);
    const { exchange } = cur.status === 'PENDING'
      ? await cancelPendingExchange({ exchangeId: req.params.id, reason, performedBy })
      : await cancelProductExchange({ exchangeId: req.params.id, reason, performedBy });
    res.json({ success: true, data: toDto(exchange.toObject ? exchange.toObject() : exchange) });
  } catch (e) { next(e); }
}

module.exports = { list, getOne, create, complete, cancel, drafts };
