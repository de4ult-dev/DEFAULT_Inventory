const mongoose = require('mongoose');
const PurchaseReturn = require('./purchaseReturn');
const PurchaseReturnDraft = require('./purchaseReturnDraft');
const svc = require('./purchaseReturns.service');
const { makeDraftHandlers, baseDto, httpErr, validId } = require('../../shared/utils/drafts');
const { assertWarehouseAccessOrDefault } = require('../warehouses/warehouses.core');
const { toDecimal } = require('../../shared/utils/money');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const name = (u) => (u && u.fullName ? u.fullName : '');
const money = (amount, currency) => ({ usd: currency === 'USD' ? amount : 0, kz: currency === 'Kz' ? amount : 0 });

function toDto(d) {
    return {
        id: String(d._id),
        number: d.number,
        status: d.status,
        supplierId: String(d.supplierId),
        supplier: d.supplierNameSnapshot || '',
        sourceType: d.sourceType,
        sourceId: String(d.sourceId),
        sourceNumber: d.sourceNumber || '',
        warehouseId: d.warehouseId ? String(d.warehouseId) : null,
        currency: d.currency,
        totalAmount: d.totalAmount,
        total: money(d.totalAmount, d.currency),
        quantity: (d.items || []).reduce((s, i) => s + (i.quantity || 0), 0),
        itemsCount: (d.items || []).length,
        supplierEffect: d.supplierEffect || undefined,
        reason: d.reason || '',
        date: d.date,
        cancelledAt: d.cancelledAt || null,
        cancelReason: d.cancelReason || '',
        createdByName: name(d.createdBy),
    };
}

function toDetail(d) {
    return {
        ...toDto(d),
        lines: (d.items || []).map((i) => ({
            productId: String(i.productId),
            sku: i.skuSnapshot || '',
            name: i.nameSnapshot || '',
            quantity: i.quantity,
            unitCost: i.unitCost,
            currency: i.currency,
            payableUnitCost: i.payableUnitCost,
            lineTotal: i.lineTotal,
            sourceQuantity: i.sourceQuantity || 0,
        })),
    };
}

const wrap = (fn) => async (req, res, next) => {
    try {
        await fn(req, res);
    } catch (e) {
        if (e && e.statusCode && e.statusCode < 500) return fail(res, e.statusCode, e.message);
        return next(e);
    }
};

const list = wrap(async (req, res) => {
    const q = {};
    const status = String(req.query.status || '').toUpperCase();
    if (['POSTED', 'CANCELLED'].includes(status)) q.status = status;
    if (req.query.supplierId) {
        if (!validId(req.query.supplierId)) return fail(res, 400, 'Invalid supplierId.');
        q.supplierId = req.query.supplierId;
    }
    if (req.query.sourceId) {
        if (!validId(req.query.sourceId)) return fail(res, 400, 'Invalid sourceId.');
        q.sourceId = req.query.sourceId;
    }
    if (req.query.search) {
        const esc = String(req.query.search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        q.$or = [{ number: new RegExp(esc, 'i') }, { supplierNameSnapshot: new RegExp(esc, 'i') }, { sourceNumber: new RegExp(esc, 'i') }];
    }
    const rows = await PurchaseReturn.find(q).sort({ date: -1, createdAt: -1 }).limit(300).populate('createdBy', 'fullName').lean();
    res.json({ success: true, total: rows.length, data: rows.map(toDto) });
});

const getOne = wrap(async (req, res) => {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid purchase return id.');
    const d = await PurchaseReturn.findById(req.params.id).populate('createdBy', 'fullName').lean();
    if (!d) return fail(res, 404, 'Purchase return not found.');
    res.json({ success: true, data: toDetail(d) });
});

const sources = wrap(async (req, res) => {
    const rows = await svc.listSources({
        supplierId: req.query.supplierId || null,
        search: req.query.search || '',
        limit: req.query.limit,
    });
    res.json({ success: true, total: rows.length, data: rows });
});

const returnable = wrap(async (req, res) => {
    const out = await svc.getReturnable(req.params.id);
    res.json({ success: true, data: out });
});

const create = wrap(async (req, res) => {
    const b = req.body || {};
    await assertWarehouseAccessOrDefault(req.user, b.warehouseId || null);
    const out = await svc.createPurchaseReturn({
        sourceId: b.sourceId,
        warehouseId: b.warehouseId || null,
        items: b.items || [],
        reason: b.reason || '',
        performedBy: req.user._id,
        date: b.date ? new Date(b.date) : new Date(),
    });
    res.status(201).json({
        success: true,
        data: toDetail(out.purchaseReturn.toObject()),
        supplierBalances: { usd: out.supplier.balances.usd, kz: out.supplier.balances.kz },
        supplierCredit: { usd: out.supplier.creditBalances.usd, kz: out.supplier.creditBalances.kz },
    });
});

const cancel = wrap(async (req, res) => {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid purchase return id.');
    const out = await svc.cancelPurchaseReturn({
        purchaseReturnId: req.params.id,
        reason: (req.body || {}).reason || '',
        performedBy: req.user._id,
        date: new Date(),
    });
    res.json({
        success: true,
        data: toDetail(out.purchaseReturn.toObject()),
        supplierBalances: { usd: out.supplier.balances.usd, kz: out.supplier.balances.kz },
        supplierCredit: { usd: out.supplier.creditBalances.usd, kz: out.supplier.creditBalances.kz },
    });
});

// Drafts: no number, no stock and no supplier effect until posted.
const draftToDto = (d) => ({
    ...baseDto(d),
    sourceType: d.sourceType,
    sourceId: String(d.sourceId),
    supplierId: d.supplierId ? String(d.supplierId) : null,
    warehouseId: d.warehouseId ? String(d.warehouseId) : null,
    items: (d.items || []).map((i) => ({ productId: String(i.productId), quantity: i.quantity })),
    reason: d.reason || '',
    date: d.date || null,
});

async function cleanDraft(body, user) {
    const sourceId = body.sourceId;
    const src = await svc.loadSource(sourceId);
    await assertWarehouseAccessOrDefault(user, body.warehouseId || null);
    const items = Array.isArray(body.items) ? body.items : [];
    if (items.length === 0) throw httpErr(400, 'A purchase return needs at least one item.');
    const { lines } = await svc.getReturnable(sourceId);
    const seen = new Set();
    const cleaned = [];
    for (const raw of items) {
        if (!raw || !validId(raw.productId)) throw httpErr(400, 'Each item needs a valid productId.');
        const key = String(raw.productId);
        if (seen.has(key)) throw httpErr(400, `Product ${key} appears twice in the return.`);
        seen.add(key);
        const qty = toDecimal(raw.quantity);
        if (qty.lte(0)) throw httpErr(400, 'Every returned quantity must be greater than zero.');
        const line = lines.find((l) => l.productId === key);
        if (!line) throw httpErr(400, `Product ${key} is not part of ${src.number}.`);
        if (qty.gt(toDecimal(line.remainingQuantity))) {
            throw httpErr(400, `Return quantity ${qty.toNumber()} for ${line.sku || key} exceeds what can still be returned from ${src.number} (remaining ${line.remainingQuantity}).`);
        }
        cleaned.push({ productId: raw.productId, quantity: qty.toDecimalPlaces(6).toNumber() });
    }
    return {
        sourceType: src.type,
        sourceId: src._id,
        supplierId: src.supplierId,
        warehouseId: body.warehouseId || null,
        items: cleaned,
        reason: body.reason || '',
        date: body.date ? new Date(body.date) : null,
    };
}

const drafts = makeDraftHandlers({
    Model: PurchaseReturnDraft,
    label: 'Purchase return',
    clean: cleanDraft,
    toDto: draftToDto,
    post: async (draft, body, user) => {
        await assertWarehouseAccessOrDefault(user, draft.warehouseId || null);
        const out = await svc.createPurchaseReturn({
            sourceId: draft.sourceId,
            warehouseId: draft.warehouseId || null,
            items: (draft.items || []).map((i) => ({ productId: i.productId, quantity: i.quantity })),
            reason: body.reason || draft.reason || '',
            performedBy: user._id,
            date: draft.date || new Date(),
        });
        return { documentId: out.purchaseReturn._id, document: toDetail(out.purchaseReturn.toObject()) };
    },
});

module.exports = { list, getOne, sources, returnable, create, cancel, drafts };
