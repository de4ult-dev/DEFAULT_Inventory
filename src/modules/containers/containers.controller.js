const mongoose = require('mongoose');
const PurchaseOrder = require('../purchasing/purchaseOrder');
const Supplier = require('../suppliers/supplier');
const { createContainerOrder, receiveContainer } = require('../purchasing/purchasing.service');
const { runInTransaction } = require('../../shared/utils/transaction');
const { subMoney } = require('../../shared/utils/money');
const { logAudit } = require('../../shared/services/audit.service');
const { assertWarehouseAccessOrDefault } = require('../warehouses/warehouses.core');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');

// الاسم اللي الفرونت بيعرضه في عمود Status
function displayStatus(o) {
  if (o.status === 'CANCELLED') return 'Cancelled';
  if (o.status === 'RECEIVED') return 'Arrived';
  if (o.status === 'PARTIAL') return 'Partial';
  if (o.shipmentStatus === 'CLEARED') return 'Cleared';
  if (o.shipmentStatus === 'AT_PORT') return 'Processing';
  return 'In Transit';
}

function toDto(o) {
  return {
    id: String(o._id),
    ref: o.number,
    containerNumber: o.containerNumber || '',
    supplierId: String(o.supplierId),
    supplier: o.supplierNameSnapshot,
    departure: day(o.departureDate),
    arrival: day(o.estimatedArrival),
    items: (o.items || []).reduce((s, i) => s + (i.quantity || 0), 0),
    totalCost: o.totalAmount || 0,
    currency: o.currency,
    status: displayStatus(o),
    orderStatus: o.status,
    shipmentStatus: o.shipmentStatus,
    notes: o.notes || '',
    date: o.date,
  };
}

function toDetail(o, receipts = []) {
  return {
    ...toDto(o),
    lines: (o.items || []).map((i) => ({
      productId: String(i.productId),
      sku: i.skuSnapshot,
      name: i.nameSnapshot,
      quantity: i.quantity,
      receivedQuantity: i.receivedQuantity || 0,
      unitCost: i.unitCost,
      lineTotal: i.lineTotal,
    })),
    receipts: receipts.map((r) => ({
      id: String(r._id),
      number: r.number,
      date: r.date,
      goodsAmount: r.goodsAmount,
      additionalCosts: r.additionalCosts,
      items: r.items,
    })),
  };
}

// GET /api/containers?status=&supplierId=&search=
async function list(req, res, next) {
  try {
    const { supplierId, search, status } = req.query;
    const q = { type: 'CONTAINER_ORDER' };
    if (supplierId && validId(supplierId)) q.supplierId = supplierId;
    if (search) {
      const rx = new RegExp(esc(search), 'i');
      q.$or = [{ number: rx }, { supplierNameSnapshot: rx }, { containerNumber: rx }];
    }
    let rows = await PurchaseOrder.find(q).sort({ date: -1 }).lean();
    let data = rows.map(toDto);
    if (status && status !== 'All') data = data.filter((r) => r.status.toLowerCase() === String(status).toLowerCase());
    res.json({ success: true, total: data.length, data });
  } catch (e) { next(e); }
}

// GET /api/containers/stats  (الكروت)
async function stats(req, res, next) {
  try {
    const rows = await PurchaseOrder.find({ type: 'CONTAINER_ORDER' }).lean();
    const live = rows.filter((o) => o.status !== 'CANCELLED');
    const st = live.map(displayStatus);
    // Money is never added across currencies: a Kz container's value must not be counted as USD.
    const sumFor = (currency) => Math.round(
      live.filter((o) => (o.currency || 'USD') === currency).reduce((s, o) => s + (o.totalAmount || 0), 0) * 100,
    ) / 100;
    const usd = sumFor('USD');
    const kz = sumFor('Kz');
    res.json({
      success: true,
      data: {
        totalContainers: rows.length,
        inTransit: st.filter((s) => s === 'In Transit').length,
        arrived: st.filter((s) => s === 'Arrived').length,
        totalValueUsd: usd,
        totalValueKz: kz,
        totalValue: { usd, kz },
      },
    });
  } catch (e) { next(e); }
}

async function getOne(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid container id.');
    const o = await PurchaseOrder.findOne({ _id: req.params.id, type: 'CONTAINER_ORDER' }).lean();
    if (!o) return fail(res, 404, 'Container not found.');
    const receipts = await PurchaseOrder.find({ parentOrderId: o._id, type: 'CONTAINER_RECEIPT' }).sort({ date: 1 }).lean();
    res.json({ success: true, data: toDetail(o, receipts) });
  } catch (e) { next(e); }
}

// POST /api/containers
// body: { supplierId, containerNumber, departureDate, estimatedArrival, notes,
//         items:[{ productId, quantity, unitCost }] }  (بالدولار، مورد EXTERNAL بس)
async function create(req, res, next) {
  try {
    const b = req.body || {};
    if (!b.supplierId || !validId(b.supplierId)) return fail(res, 400, 'Valid supplierId is required.');
    const { order } = await createContainerOrder({
      supplierId: b.supplierId,
      items: b.items,
      notes: b.notes || '',
      performedBy: req.user?._id || null,
    });
    const upd = { containerNumber: b.containerNumber || '' };
    if (b.departureDate) upd.departureDate = new Date(b.departureDate);
    if (b.estimatedArrival) upd.estimatedArrival = new Date(b.estimatedArrival);
    const fresh = await PurchaseOrder.findByIdAndUpdate(order._id, upd, { new: true }).lean();
    res.status(201).json({ success: true, data: toDetail(fresh) });
  } catch (e) { next(e); }
}

// PATCH /api/containers/:id/shipment-status  body: { shipmentStatus: IN_TRANSIT|AT_PORT|CLEARED, estimatedArrival? }
async function setShipmentStatus(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid container id.');
    const { shipmentStatus, estimatedArrival, departureDate } = req.body || {};
    if (!['IN_TRANSIT', 'AT_PORT', 'CLEARED'].includes(shipmentStatus)) {
      return fail(res, 400, 'shipmentStatus must be IN_TRANSIT, AT_PORT or CLEARED.');
    }
    const o = await PurchaseOrder.findOne({ _id: req.params.id, type: 'CONTAINER_ORDER' });
    if (!o) return fail(res, 404, 'Container not found.');
    if (['RECEIVED', 'CANCELLED'].includes(o.status)) return fail(res, 400, `Container is already ${o.status}.`);
    o.shipmentStatus = shipmentStatus;
    if (estimatedArrival) o.estimatedArrival = new Date(estimatedArrival);
    if (departureDate) o.departureDate = new Date(departureDate);
    await o.save();
    res.json({ success: true, data: toDto(o.toObject()) });
  } catch (e) { next(e); }
}

// POST /api/containers/:id/receive
// body (كله اختياري): { items:[{productId, quantity, damagedQuantity, unitCost}],
//   additionalCosts:{customs, transport, other, currency, cashboxId, exchangeRate}, notes,
//   warehouseId (اختياري: بدونه المستودع الرئيسي) }
async function receive(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid container id.');
    const b = req.body || {};
    await assertWarehouseAccessOrDefault(req.user, b.warehouseId || null);
    const { receipt, order } = await receiveContainer({
      warehouseId: b.warehouseId || null,
      purchaseOrderId: req.params.id,
      items: b.items || null,
      additionalCosts: b.additionalCosts || {},
      notes: b.notes || '',
      performedBy: req.user?._id || null,
    });
    res.json({
      success: true,
      data: { container: toDto(order.toObject()), receiptNumber: receipt.number, receipt },
    });
  } catch (e) { next(e); }
}

// POST /api/containers/:id/cancel  body: { reason }  (قبل أي استلام بس)
async function cancel(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid container id.');
    const reason = (req.body && req.body.reason) || '';
    const result = await runInTransaction(async (session) => {
      const o = await PurchaseOrder.findOne({ _id: req.params.id, type: 'CONTAINER_ORDER' }).session(session);
      if (!o) { const e = new Error('Container not found.'); e.statusCode = 404; throw e; }
      if (o.status !== 'AWAITING_RECEIPT') {
        const e = new Error(`Only containers awaiting receipt can be cancelled (current: ${o.status}).`);
        e.statusCode = 400; throw e;
      }
      const sup = await Supplier.findById(o.supplierId).session(session);
      if (sup) {
        sup.balances.usd = subMoney(sup.balances.usd, o.totalAmount, 2);
        await sup.save({ session });
      }
      o.status = 'CANCELLED';
      if (reason) o.notes = `${o.notes ? o.notes + ' | ' : ''}Cancelled: ${reason}`;
      await o.save({ session });
      await logAudit({
        entityType: 'PurchaseOrder', entityId: o._id, entityNumber: o.number,
        action: 'CANCEL', reason: reason || `Cancelled container order ${o.number}`,
        before: { status: 'AWAITING_RECEIPT' }, after: { status: 'CANCELLED' },
        performedBy: req.user?._id || null, timestamp: new Date(),
      }, session);
      return o;
    });
    res.json({ success: true, data: toDto(result.toObject()) });
  } catch (e) { next(e); }
}

module.exports = { list, stats, getOne, create, setShipmentStatus, receive, cancel };
