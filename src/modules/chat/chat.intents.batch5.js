const { cleanQuery, buildScopeFilter, fmt } = require('./chat.intents');
const { normalize, looseRegexSource } = require('./chat.dictionary');

const FINANCE_ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT'];
const PURCHASE_ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'WAREHOUSE'];

// Loads a model only when a question needs it, so a wrong path or export name
// shows a clear error in the chat instead of stopping the whole server.
function getModel(modulePath, exportName) {
    const m = require(modulePath);
    const model = m[exportName] ?? m.default ?? m;
    if (typeof model.find !== 'function') {
        throw new Error(`${modulePath} does not export a Mongoose model (${exportName})`);
    }
    return model;
}

function countFrom(normalized, fallback, max) {
    const m = normalized.match(/(\d+)/);
    const n = m ? Number(m[1]) : fallback;
    return Math.min(Math.max(n, 1), max);
}

// Default period is this month.
function periodFrom(normalized) {
    const now = new Date();
    if (/كل الوقت|all time|ever/.test(normalized)) return { from: new Date(0), key: 'all' };
    if (/اسبوع|week/.test(normalized)) {
        return { from: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6), key: 'week' };
    }
    if (/النهارده|اليوم|today/.test(normalized)) {
        return { from: new Date(now.getFullYear(), now.getMonth(), now.getDate()), key: 'today' };
    }
    return { from: new Date(now.getFullYear(), now.getMonth(), 1), key: 'month' };
}

const PERIOD_LABEL = {
    today: { ar: 'النهارده', en: 'today' },
    week: { ar: 'آخر 7 أيام', en: 'the last 7 days' },
    month: { ar: 'الشهر ده', en: 'this month' },
    all: { ar: 'من الأول', en: 'all time' },
};

const TYPE_LABEL = {
    CONTAINER_ORDER: { ar: 'طلب حاوية', en: 'container order' },
    CONTAINER_RECEIPT: { ar: 'استلام حاوية', en: 'container receipt' },
    LOCAL_PURCHASE: { ar: 'شراء محلي', en: 'local purchase' },
};

const STATUS_LABEL = {
    DRAFT: { ar: 'مسودة', en: 'draft' },
    AWAITING_RECEIPT: { ar: 'مستني الاستلام', en: 'awaiting receipt' },
    PARTIAL: { ar: 'استلام جزئي', en: 'partly received' },
    RECEIVED: { ar: 'تم الاستلام', en: 'received' },
    CANCELLED: { ar: 'ملغي', en: 'cancelled' },
};

const label = (map, key, lang) => map[key]?.[lang] ?? key ?? '-';
const dateText = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '-');

const SUPPLIER_STOP = new Set([
    'رصيد', 'حساب', 'المورد', 'مورد', 'الموردين', 'موردين', 'مستحقات', 'مديونيه', 'علينا', 'كام', 'ايه', 'هو',
    'بتاع', 'بتاعه', 'لل', 'فلوس', 'ندين', 'لمين', 'للموردين', 'لموردين', 'للمورد', 'لمورد', 'عليهم', 'عليه',
    'كده', 'كلهم', 'كل',
    'balance', 'of', 'the', 'supplier', 'vendor', 'account', 'owe', 'we', 'how', 'much', 'do', 'to', 'for',
    'what', 'whats', "what's", 'is', 'show', 'me', 'suppliers', 'vendors', 'payable', 'payables', 'debts',
    'debt', 'please',
]);

const intents = [
    {
        id: 'latest_purchases',
        roles: PURCHASE_ROLES,
        priority: 32,
        examples: [
            { ar: 'آخر المشتريات', en: 'latest purchases' },
            { ar: 'آخر 3 مشتريات', en: 'last 3 purchases' },
        ],
        patterns: [
            /(اخر|احدث) (\d+ )?(ال)?(مشتريات|اوامر شراء|امر شراء|شراء)/,
            /\b(latest|last|recent|newest) (\d+ )?(purchases|purchase orders?|purchase)\b/,
        ],
        async run(ctx) {
            const PurchaseOrder = getModel('../purchasing/purchaseOrder', 'PurchaseOrder');
            const n = countFrom(ctx.normalized, 5, 10);
            const orders = await PurchaseOrder.find({ ...buildScopeFilter(ctx.tenant), status: { $ne: 'CANCELLED' } })
                .select('number type supplierNameSnapshot currency status totalAmount date')
                .sort({ date: -1, createdAt: -1 })
                .limit(n)
                .lean();
            return { orders };
        },
        reply(data, lang) {
            if (!data.orders.length) return lang === 'ar' ? 'مفيش مشتريات لسه.' : 'No purchases yet.';
            const lines = data.orders.map((o) =>
                lang === 'ar'
                    ? `- ${o.number} | ${label(TYPE_LABEL, o.type, 'ar')} | ${o.supplierNameSnapshot || '-'} | ${dateText(o.date)} | ${label(STATUS_LABEL, o.status, 'ar')} | ${fmt(o.totalAmount)} ${o.currency}`
                    : `- ${o.number} | ${label(TYPE_LABEL, o.type, 'en')} | ${o.supplierNameSnapshot || '-'} | ${dateText(o.date)} | ${label(STATUS_LABEL, o.status, 'en')} | ${fmt(o.totalAmount)} ${o.currency}`
            );
            return `${lang === 'ar' ? 'آخر المشتريات' : 'Latest purchases'}:\n${lines.join('\n')}`;
        },
    },
    {
        id: 'purchases_summary',
        roles: FINANCE_ROLES,
        priority: 30,
        examples: [
            { ar: 'مشتريات الشهر', en: 'purchases this month' },
            { ar: 'مشتريات الأسبوع', en: 'purchases this week' },
        ],
        patterns: [/مشتريات/, /\b(purchases|purchasing|bought)\b/],
        async run(ctx) {
            const PurchaseOrder = getModel('../purchasing/purchaseOrder', 'PurchaseOrder');
            const { from, key } = periodFrom(ctx.normalized);
            // Counts only goods already received: local purchases and container receipts.
            // Container orders and drafts are not spending yet.
            const rows = await PurchaseOrder.aggregate([
                {
                    $match: {
                        ...buildScopeFilter(ctx.tenant),
                        type: { $in: ['LOCAL_PURCHASE', 'CONTAINER_RECEIPT'] },
                        status: { $in: ['RECEIVED', 'PARTIAL'] },
                        date: { $gte: from },
                    },
                },
                { $group: { _id: '$currency', count: { $sum: 1 }, total: { $sum: '$totalAmount' } } },
            ]);
            return { key, rows };
        },
        reply(data, lang) {
            const period = PERIOD_LABEL[data.key][lang];
            if (!data.rows.length) return lang === 'ar' ? `مفيش مشتريات ${period}.` : `No purchases ${period}.`;
            const count = data.rows.reduce((s, r) => s + r.count, 0);
            const sum = data.rows.map((r) => `${fmt(r.total)} ${r._id}`).join(' + ');
            return lang === 'ar'
                ? `مشتريات ${period}: ${fmt(count)} أمر\nالإجمالي: ${sum}`
                : `Purchases ${period}: ${fmt(count)} ${count === 1 ? 'order' : 'orders'}\nTotal: ${sum}`;
        },
    },
    {
        id: 'supplier_balance',
        roles: FINANCE_ROLES,
        priority: 35,
        examples: [
            { ar: 'رصيد المورد أحمد', en: 'balance of supplier Ahmed' },
            { ar: 'علينا كام للموردين', en: 'what do we owe suppliers' },
        ],
        patterns: [
            /(رصيد|حساب|مستحقات|مديونيه) (ال)?(مورد|موردين)|علينا (كام |فلوس )?(لل|ل)?(ال)?موردين|ندين|فلوس (ال)?موردين|كام (ال)?موردين/,
            /\b(supplier|vendor)s? (balance|debts?|payables?)\b|\bbalance of (supplier|vendor)\b|\bowe (to )?(our )?(suppliers|vendors)\b|\bpayables?\b/,
        ],
        async run(ctx) {
            const Supplier = getModel('../suppliers/supplier', 'Supplier');
            const query = cleanQuery(ctx.text, SUPPLIER_STOP);
            const base = { ...buildScopeFilter(ctx.tenant), isActive: true };
            if (!query) {
                const suppliers = await Supplier.find({
                    ...base,
                    $or: [{ 'balances.usd': { $gt: 0 } }, { 'balances.kz': { $gt: 0 } }],
                })
                    .select('name balances')
                    .sort({ 'balances.usd': -1, 'balances.kz': -1 })
                    .limit(10)
                    .lean();
                return { query: '', suppliers };
            }
            const suppliers = await Supplier.find({
                ...base,
                name: { $regex: looseRegexSource(normalize(query)), $options: 'i' },
            })
                .select('name balances')
                .limit(3)
                .lean();
            return { query, suppliers };
        },
        reply(data, lang) {
            if (!data.suppliers.length) {
                if (!data.query) return lang === 'ar' ? 'مفيش مستحقات للموردين.' : 'We owe no supplier anything.';
                return lang === 'ar'
                    ? `ملقيتش مورد باسم "${data.query}". اكتب الاسم زي ما هو متسجل.`
                    : `No supplier found named "${data.query}". Type the name as it is saved.`;
            }
            const lines = data.suppliers.map((s) => {
                const b = s.balances ?? {};
                return lang === 'ar'
                    ? `- ${s.name}: علينا ${fmt(b.usd)} دولار و${fmt(b.kz)} كوانزا`
                    : `- ${s.name}: we owe ${fmt(b.usd)} USD and ${fmt(b.kz)} Kz`;
            });
            if (data.query) return lines.join('\n');
            return `${lang === 'ar' ? 'مستحقات الموردين (الأكبر الأول)' : 'Supplier payables (largest first)'}:\n${lines.join('\n')}`;
        },
    },
    {
        id: 'awaiting_receipt',
        roles: PURCHASE_ROLES,
        priority: 31,
        examples: [
            { ar: 'الحاويات في الطريق', en: 'orders awaiting receipt' },
            { ar: 'طلبات لسه مستنية استلام', en: 'incoming containers' },
        ],
        patterns: [
            /حاويات|حاويه|في الطريق|مستني(ه)? استلام|مستنيه استلام|لسه مااستلمناش|لسه ماوصلش/,
            /\b(containers?|awaiting receipt|pending (purchase )?orders?|incoming (orders|shipments|containers)|in transit)\b/,
        ],
        async run(ctx) {
            const PurchaseOrder = getModel('../purchasing/purchaseOrder', 'PurchaseOrder');
            const orders = await PurchaseOrder.find({
                ...buildScopeFilter(ctx.tenant),
                type: 'CONTAINER_ORDER',
                status: { $in: ['AWAITING_RECEIPT', 'PARTIAL'] },
            })
                .select('number supplierNameSnapshot currency status totalAmount date items')
                .sort({ date: 1 })
                .limit(10)
                .lean();
            return { orders };
        },
        reply(data, lang) {
            if (!data.orders.length) {
                return lang === 'ar' ? 'مفيش طلبات حاويات مستنية استلام.' : 'No container orders are waiting for receipt.';
            }
            const lines = data.orders.map((o) => {
                const items = o.items ?? [];
                const ordered = items.reduce((s, i) => s + (i.quantity ?? 0), 0);
                const received = items.reduce((s, i) => s + (i.receivedQuantity ?? 0), 0);
                return lang === 'ar'
                    ? `- ${o.number} | ${o.supplierNameSnapshot || '-'} | ${dateText(o.date)} | ${label(STATUS_LABEL, o.status, 'ar')} | اتستلم ${fmt(received)} من ${fmt(ordered)} | ${fmt(o.totalAmount)} ${o.currency}`
                    : `- ${o.number} | ${o.supplierNameSnapshot || '-'} | ${dateText(o.date)} | ${label(STATUS_LABEL, o.status, 'en')} | received ${fmt(received)} of ${fmt(ordered)} | ${fmt(o.totalAmount)} ${o.currency}`;
            });
            return `${lang === 'ar' ? 'طلبات حاويات مستنية استلام (الأقدم أول)' : 'Container orders waiting for receipt (oldest first)'}:\n${lines.join('\n')}`;
        },
    },
];

module.exports = { intents };
