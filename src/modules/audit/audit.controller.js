const mongoose = require('mongoose');
const AuditLog = require('../../shared/models/auditLog');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ACTIONS = AuditLog.schema.path('action').enumValues;

// What each entity type is called on the audit page, and on the Arabic print.
const TYPES = {
    Invoice: { en: 'Sales invoice', ar: 'فاتورة بيع' },
    ReturnInvoice: { en: 'Return', ar: 'مرتجع' },
    Collection: { en: 'Collection', ar: 'تحصيل' },
    Expense: { en: 'Expense', ar: 'مصروف' },
    ExpenseCategory: { en: 'Expense category', ar: 'فئة مصروف' },
    PurchaseOrder: { en: 'Purchase', ar: 'مشتريات' },
    PurchaseReturn: { en: 'Purchase return', ar: 'مرتجع مشتريات' },
    SupplierPayment: { en: 'Supplier payment', ar: 'دفعة مورد' },
    Supplier: { en: 'Supplier', ar: 'مورد' },
    SupplierReplacement: { en: 'Supplier replacement', ar: 'استبدال من مورد' },
    Customer: { en: 'Customer', ar: 'عميل' },
    Product: { en: 'Product', ar: 'منتج' },
    ProductExchange: { en: 'Product exchange', ar: 'تبادل منتجات' },
    StockMove: { en: 'Stock movement', ar: 'حركة مخزون' },
    StockOpening: { en: 'Opening stock', ar: 'مخزون افتتاحي' },
    Warehouse: { en: 'Warehouse', ar: 'مخزن' },
    WarehouseTransfer: { en: 'Warehouse transfer', ar: 'تحويل مخزني' },
    WorkerTransfer: { en: 'Worker transfer', ar: 'تحويل عهدة' },
    Cashbox: { en: 'Cashbox', ar: 'خزنة' },
    CashMove: { en: 'Cashbox movement', ar: 'حركة خزنة' },
    CashboxTransfer: { en: 'Cashbox transfer', ar: 'تحويل بين الخزائن' },
    OpeningBalance: { en: 'Opening balance', ar: 'رصيد افتتاحي' },
    Proforma: { en: 'Proforma', ar: 'عرض سعر' },
    ShareLink: { en: 'Share link', ar: 'رابط مشاركة' },
    Settings: { en: 'Settings', ar: 'الإعدادات' },
    User: { en: 'User', ar: 'مستخدم' },
    AiCall: { en: 'AI call', ar: 'سؤال للذكاء الاصطناعي' },
};
const typeLabel = (code) => (TYPES[code] ? TYPES[code].en : String(code || '').replace(/([a-z])([A-Z])/g, '$1 $2'));
const typeLabelAr = (code) => (TYPES[code] ? TYPES[code].ar : typeLabel(code));

// Period shortcuts for the page's Period drop-down. Anything else uses from/to.
const PERIODS = { today: 1, '7d': 7, '30d': 30, '90d': 90 };

function resolveEntityType(raw) {
    const want = String(raw).trim().toLowerCase();
    return Object.keys(TYPES).find((k) => k.toLowerCase() === want || TYPES[k].en.toLowerCase() === want) || null;
}

/** The money of one entry: stored on new rows, read from the snapshot on older ones. */
function moneyOf(a) {
    if (a.amount !== null && a.amount !== undefined && a.currency) return { amount: a.amount, currency: a.currency };
    const src = a.after && typeof a.after === 'object' ? a.after : a.before;
    if (!src || typeof src !== 'object') return { amount: null, currency: null };
    let sawZero = false;
    for (const k of ['totalAmount', 'amount', 'paidAmount', 'goodsAmount', 'paid', 'totals', 'total']) {
        const v = src[k];
        if (typeof v === 'number' && v === 0) sawZero = true;
        if (typeof v === 'number' && Number.isFinite(v) && v !== 0) {
            const cur = ['currency', 'paidCurrency'].map((c) => src[c]).find((c) => c === 'USD' || c === 'Kz') || null;
            return { amount: v, currency: cur };
        }
        if (v && typeof v === 'object' && (v.usd !== undefined || v.kz !== undefined)) {
            const usd = Number(v.usd) || 0;
            const kz = Number(v.kz) || 0;
            if (usd !== 0) return { amount: usd, currency: 'USD' };
            if (kz !== 0) return { amount: kz, currency: 'Kz' };
            continue;
        }
    }
    return sawZero ? { amount: 0, currency: null } : { amount: null, currency: null };
}

function partyOf(a) {
    if (a.party) return a.party;
    const src = a.after && typeof a.after === 'object' ? a.after : a.before;
    if (!src || typeof src !== 'object') return '';
    for (const k of ['supplierName', 'supplierNameSnapshot', 'customerName', 'customerNameSnapshot', 'cashboxName', 'warehouseName', 'name', 'fullName']) {
        const v = src[k];
        // never a raw id in the Party column
        if (typeof v === 'string' && v.trim() && !/^[0-9a-f]{24}$/i.test(v.trim())) return v.trim();
    }
    return '';
}

function toDto(a) {
    const p = a.performedBy;
    const money = moneyOf(a);
    return {
        id: String(a._id),
        timestamp: a.timestamp,
        typeCode: a.entityType,
        entityType: a.entityType,
        type: typeLabel(a.entityType),
        typeAr: typeLabelAr(a.entityType),
        action: a.action,
        // A reference that is really a raw id (an entry written without a document number) is not shown as one.
        reference: /^[0-9a-f]{24}$/i.test(String(a.entityNumber || '').trim()) ? '' : (a.entityNumber || ''),
        party: partyOf(a),
        amount: money.amount,
        currency: money.currency,
        userName: p && p.fullName ? p.fullName : '',
        // The role the person was signed in with, so a row says who acted and as what.
        userRole: p && p.role ? p.role : '',
        performedByName: p && p.fullName ? p.fullName : '',
        performedById: p && p._id ? String(p._id) : p ? String(p) : null,
        reason: a.reason || '',
        entityId: a.entityId ? String(a.entityId) : null,
    };
}

/** Builds the query from the page's filters. Shared by the list and the export. */
function buildFilter(query) {
    const filter = {};
    if (query.type || query.entityType) {
        const code = resolveEntityType(query.type || query.entityType);
        if (!code) return { error: 'Invalid type.' };
        filter.entityType = code;
    }
    if (query.entityId) {
        if (!validId(query.entityId)) return { error: 'Invalid entityId.' };
        filter.entityId = query.entityId;
    }
    if (query.action) {
        const a = String(query.action).toUpperCase();
        if (!ACTIONS.includes(a)) return { error: 'Invalid action.' };
        filter.action = a;
    }
    const user = query.user || query.performedBy;
    if (user) {
        if (!validId(user)) return { error: 'Invalid user.' };
        filter.performedBy = user;
    }
    if (query.currency) {
        const c = String(query.currency).trim().toUpperCase();
        const norm = c === 'USD' ? 'USD' : c === 'KZ' ? 'Kz' : null;
        if (!norm) return { error: 'Currency must be USD or Kz.' };
        filter.currency = norm;
    }
    if (query.q) {
        const rx = new RegExp(esc(String(query.q).trim()), 'i');
        filter.$or = [{ entityNumber: rx }, { party: rx }, { reason: rx }];
    }
    const ts = {};
    if (query.from) {
        const d = new Date(query.from);
        if (isNaN(d)) return { error: 'Invalid from date.' };
        ts.$gte = d;
    }
    if (query.to) {
        const d = new Date(query.to);
        if (isNaN(d)) return { error: 'Invalid to date.' };
        if (/^\d{4}-\d{2}-\d{2}$/.test(String(query.to))) d.setUTCHours(23, 59, 59, 999);
        ts.$lte = d;
    }
    if (!query.from && !query.to && query.period && String(query.period).toLowerCase() !== 'all') {
        const days = PERIODS[String(query.period).toLowerCase()];
        if (!days) return { error: 'Invalid period.' };
        ts.$gte = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    }
    if (ts.$gte && ts.$lte && ts.$gte > ts.$lte) return { error: 'from must be before to.' };
    if (Object.keys(ts).length) filter.timestamp = ts;
    return { filter };
}

// GET /api/audit-logs?type=&action=&user=&currency=&q=&from=&to=&period=&page=&limit=
async function list(req, res, next) {
    try {
        const built = buildFilter(req.query);
        if (built.error) return fail(res, 400, built.error);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 200);
        const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
        const [rows, total] = await Promise.all([
            AuditLog.find(built.filter).sort({ timestamp: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).populate('performedBy', 'fullName role').lean(),
            AuditLog.countDocuments(built.filter),
        ]);
        res.json({ success: true, total, page, limit, pages: Math.max(1, Math.ceil(total / limit)), count: rows.length, data: rows.map(toDto) });
    } catch (err) { next(err); }
}

// GET /api/audit-logs/meta : values for the filter drop-downs
async function meta(req, res, next) {
    try {
        const [entityTypes, users] = await Promise.all([
            AuditLog.distinct('entityType'),
            AuditLog.aggregate([
                { $match: { performedBy: { $ne: null } } },
                { $group: { _id: '$performedBy', count: { $sum: 1 } } },
                { $sort: { count: -1 } },
                { $limit: 200 },
                { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'u' } },
                { $project: { _id: 1, count: 1, name: { $ifNull: [{ $arrayElemAt: ['$u.fullName', 0] }, ''] }, role: { $ifNull: [{ $arrayElemAt: ['$u.role', 0] }, ''] } } },
            ]),
        ]);
        res.json({
            success: true,
            data: {
                entityTypes: entityTypes.filter(Boolean).sort(),
                types: entityTypes.filter(Boolean).sort().map((code) => ({ code, label: typeLabel(code), labelAr: typeLabelAr(code) })),
                actions: ACTIONS,
                users: users.map((u) => ({ id: String(u._id), name: u.name || '', role: u.role || '', count: u.count })),
                periods: [{ value: 'today', label: 'Today' }, { value: '7d', label: 'Last 7 days' }, { value: '30d', label: 'Last 30 days' }, { value: '90d', label: 'Last 90 days' }],
            },
        });
    } catch (err) { next(err); }
}

module.exports = { list, meta, TYPES, typeLabel, typeLabelAr, buildFilter, toDto };
