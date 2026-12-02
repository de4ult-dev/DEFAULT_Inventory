const mongoose = require('mongoose');
const OpeningBalance = require('./openingBalance');
const { createOpeningBalance, cancelOpeningBalance, hasMovements } = require('./openingBalances.service');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');

const toDto = (o) => ({
  id: String(o._id),
  number: o.number,
  kind: o.kind,
  partyId: String(o.partyId),
  party: o.partyName,
  currency: o.currency,
  direction: o.direction,
  amount: o.amount,
  date: day(o.date),
  notes: o.notes || '',
  status: o.status,
  cancelReason: o.cancelReason || '',
  cancelledAt: o.cancelledAt || null,
});

// GET /api/opening-balances?kind=&partyId=&status=
async function list(req, res, next) {
  try {
    const { kind, partyId, status } = req.query;
    const q = {};
    if (kind) {
      if (!['CUSTOMER', 'SUPPLIER', 'CASHBOX'].includes(String(kind).toUpperCase())) return fail(res, 400, 'Invalid kind.');
      q.kind = String(kind).toUpperCase();
    }
    if (partyId) { if (!validId(partyId)) return fail(res, 400, 'Invalid partyId.'); q.partyId = partyId; }
    if (status && ['POSTED', 'CANCELLED'].includes(String(status).toUpperCase())) q.status = String(status).toUpperCase();
    const rows = await OpeningBalance.find(q).sort({ createdAt: -1 }).lean();
    res.json({ success: true, total: rows.length, data: rows.map(toDto) });
  } catch (e) { next(e); }
}

async function getOne(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid id.');
    const o = await OpeningBalance.findById(req.params.id).lean();
    if (!o) return fail(res, 404, 'Opening balance not found.');
    res.json({ success: true, data: toDto(o) });
  } catch (e) { next(e); }
}

// POST /api/opening-balances  { kind, partyId, currency, amount, direction?, date?, notes? }
async function create(req, res, next) {
  try {
    const b = req.body || {};
    if (!validId(b.partyId)) return fail(res, 400, 'Invalid partyId.');
    if (b.date !== undefined && b.date !== null && b.date !== '' && isNaN(new Date(b.date))) return fail(res, 400, 'Invalid date.');
    const doc = await createOpeningBalance({
      kind: String(b.kind || '').toUpperCase(),
      partyId: b.partyId,
      currency: b.currency,
      amount: b.amount,
      direction: b.direction,
      date: b.date ? new Date(b.date) : new Date(),
      notes: String(b.notes || ''),
      performedBy: req.user._id,
    });
    res.status(201).json({ success: true, data: toDto(doc) });
  } catch (e) { next(e); }
}

// POST /api/opening-balances/:id/cancel  { reason? }
async function cancel(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid id.');
    const doc = await cancelOpeningBalance({ id: req.params.id, reason: (req.body || {}).reason || '', performedBy: req.user._id });
    res.json({ success: true, data: toDto(doc) });
  } catch (e) { next(e); }
}

// GET /api/opening-balances/status?kind=&partyId=  -> is the starting point still open for this party?
async function status(req, res, next) {
  try {
    const kind = String(req.query.kind || '').toUpperCase();
    if (!['CUSTOMER', 'SUPPLIER', 'CASHBOX'].includes(kind)) return fail(res, 400, 'Invalid kind.');
    if (!validId(req.query.partyId)) return fail(res, 400, 'Invalid partyId.');
    const locked = await hasMovements(kind, req.query.partyId, null);
    const rows = await OpeningBalance.find({ kind, partyId: req.query.partyId, status: 'POSTED' }).lean();
    res.json({ success: true, data: { locked, openingBalances: rows.map(toDto) } });
  } catch (e) { next(e); }
}

module.exports = { list, getOne, create, cancel, status };
