const { cleanQuery, buildScopeFilter, fmt, STAFF } = require('./chat.intents');

const FINANCE_ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT'];
const CUSTOMER_ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'SALES'];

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

// Reads a count from the question ("last 3 invoices", "top 10 customers"). Default and max are limited.
function countFrom(normalized, fallback, max) {
    const m = normalized.match(/(\d+)/);
    const n = m ? Number(m[1]) : fallback;
    return Math.min(Math.max(n, 1), max);
}

function periodFrom(normalized) {
    const now = new Date();
    if (/كل الوقت|الاجمالي|all time|ever/.test(normalized)) return { from: new Date(0), key: 'all' };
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

const STATUS_LABEL = {
    PAID: { ar: 'مدفوعة', en: 'paid' },
    PARTIAL: { ar: 'مدفوعة جزئيًا', en: 'partly paid' },
    UNPAID: { ar: 'غير مدفوعة', en: 'unpaid' },
    CANCELLED: { ar: 'ملغاة', en: 'cancelled' },
};

function statusText(status, lang) {
    return STATUS_LABEL[status]?.[lang] ?? status ?? '-';
}

function dateText(d) {
    return d ? new Date(d).toISOString().slice(0, 10) : '-';
}

const intents = [
    {
        id: 'latest_invoices',
        roles: CUSTOMER_ROLES,
        priority: 30,
        examples: [
            { ar: 'آخر فاتورة', en: 'latest invoice' },
            { ar: 'آخر 3 فواتير', en: 'last 3 invoices' },
        ],
        patterns: [
            /اخر (\d+ )?(فاتوره|فواتير)|احدث (\d+ )?(فاتوره|فواتير)/,
            /\b(latest|last|recent|newest) (\d+ )?invoices?\b/,
        ],
        async run(ctx) {
            const Invoice = getModel('../invoices/invoice', 'Invoice');
            const n = /فواتير|invoices/.test(ctx.normalized) ? countFrom(ctx.normalized, 5, 10) : 1;
            const invoices = await Invoice.find({ ...buildScopeFilter(ctx.tenant), status: { $ne: 'CANCELLED' } })
                .select('number customerNameSnapshot date totals paidAmount remainingAmount status')
                .sort({ date: -1, createdAt: -1 })
                .limit(n)
                .lean();
            return { invoices };
        },
        reply(data, lang) {
            if (!data.invoices.length) return lang === 'ar' ? 'مفيش فواتير لسه.' : 'No invoices yet.';
            const lines = data.invoices.map((i) => {
                const t = i.totals ?? {};
                const p = i.paidAmount ?? {};
                const r = i.remainingAmount ?? {};
                const who = i.customerNameSnapshot || (lang === 'ar' ? 'بدون عميل' : 'no customer');
                if (lang === 'ar') {
                    return `- ${i.number} | ${who} | ${dateText(i.date)} | ${statusText(i.status, 'ar')}\n  الإجمالي ${fmt(t.usd)} دولار و${fmt(t.kz)} كوانزا | المدفوع ${fmt(p.usd)} دولار و${fmt(p.kz)} كوانزا | المتبقي ${fmt(r.usd)} دولار و${fmt(r.kz)} كوانزا`;
                }
                return `- ${i.number} | ${who} | ${dateText(i.date)} | ${statusText(i.status, 'en')}\n  Total ${fmt(t.usd)} USD and ${fmt(t.kz)} Kz | Paid ${fmt(p.usd)} USD and ${fmt(p.kz)} Kz | Remaining ${fmt(r.usd)} USD and ${fmt(r.kz)} Kz`;
            });
            return `${lang === 'ar' ? 'آخر الفواتير' : 'Latest invoices'}:\n${lines.join('\n')}`;
        },
    },
    {
        id: 'top_customers',
        roles: FINANCE_ROLES,
        priority: 30,
        examples: [
            { ar: 'أكتر العملاء شراء', en: 'top customers' },
            { ar: 'أفضل 3 عملاء هذا الأسبوع', en: 'top 3 customers this week' },
        ],
        patterns: [
            /(اكتر|افضل|احسن|اكبر) (\d+ )?(ال)?(عملاء|زباين)/,
            /\b(top|best|biggest|largest) (\d+ )?(customers|clients|buyers)\b/,
        ],
        async run(ctx) {
            const Invoice = getModel('../invoices/invoice', 'Invoice');
            const { from, key } = periodFrom(ctx.normalized);
            const n = countFrom(ctx.normalized.replace(/\d+\s*(يوم|days?)/g, ''), 5, 10);
            const rows = await Invoice.aggregate([
                {
                    $match: {
                        ...buildScopeFilter(ctx.tenant),
                        status: { $ne: 'CANCELLED' },
                        customerId: { $ne: null },
                        date: { $gte: from },
                    },
                },
                {
                    $group: {
                        _id: '$customerId',
                        name: { $first: '$customerNameSnapshot' },
                        count: { $sum: 1 },
                        usd: { $sum: '$totals.usd' },
                        kz: { $sum: '$totals.kz' },
                    },
                },
                { $sort: { usd: -1, kz: -1 } },
                { $limit: n },
            ]);
            return { key, rows };
        },
        reply(data, lang) {
            const label = PERIOD_LABEL[data.key][lang];
            if (!data.rows.length) {
                return lang === 'ar' ? `مفيش مبيعات لعملاء ${label}.` : `No customer sales ${label}.`;
            }
            const lines = data.rows.map((r, idx) =>
                lang === 'ar'
                    ? `${idx + 1}) ${r.name}: ${fmt(r.usd)} دولار و${fmt(r.kz)} كوانزا (${fmt(r.count)} فاتورة)`
                    : `${idx + 1}) ${r.name}: ${fmt(r.usd)} USD and ${fmt(r.kz)} Kz (${fmt(r.count)} ${r.count === 1 ? 'invoice' : 'invoices'})`
            );
            return `${lang === 'ar' ? `أكتر العملاء شراء (${label})` : `Top customers (${label})`}:\n${lines.join('\n')}`;
        },
    },
    {
        id: 'top_debtors',
        roles: CUSTOMER_ROLES,
        priority: 35,
        examples: [
            { ar: 'مين عليه فلوس', en: 'who owes us' },
            { ar: 'أكبر المديونيات', en: 'top debtors' },
        ],
        patterns: [
            /مين (عليه|عليهم) (فلوس|مديونيه)|اكبر (ال)?(مديونيات|ديون)|اكتر (ال)?(عملاء|زباين) (مديونيه|ديون)|(ال)?(عملاء|زباين) (ال)?مديونين|عليهم فلوس/,
            /\b(top|biggest|largest) (\d+ )?(debtors|debts)\b|\bwho owes (us|me)\b|\bcustomers (who|that) owe\b|\bdebtors\b/,
        ],
        async run(ctx) {
            const Customer = getModel('../customers/customer', 'Customer');
            const n = countFrom(ctx.normalized, 5, 10);
            const customers = await Customer.find({
                ...buildScopeFilter(ctx.tenant),
                isActive: true,
                $or: [{ 'balances.usd': { $gt: 0 } }, { 'balances.kz': { $gt: 0 } }],
            })
                .select('name balances')
                .sort({ 'balances.usd': -1, 'balances.kz': -1 })
                .limit(n)
                .lean();
            return { customers };
        },
        reply(data, lang) {
            if (!data.customers.length) {
                return lang === 'ar' ? 'مفيش عملاء عليهم مديونية.' : 'No customers owe anything.';
            }
            const lines = data.customers.map((c, idx) => {
                const b = c.balances ?? {};
                return lang === 'ar'
                    ? `${idx + 1}) ${c.name}: عليه ${fmt(b.usd)} دولار و${fmt(b.kz)} كوانزا`
                    : `${idx + 1}) ${c.name}: owes ${fmt(b.usd)} USD and ${fmt(b.kz)} Kz`;
            });
            return `${lang === 'ar' ? 'أكبر المديونيات' : 'Top debtors'}:\n${lines.join('\n')}`;
        },
    },
    {
        id: 'out_of_stock',
        roles: STAFF,
        priority: 35,
        examples: [
            { ar: 'الأصناف الخالصة', en: 'out of stock' },
            { ar: 'إيه اللي خلص', en: 'what is sold out' },
        ],
        patterns: [
            /خالص|خلصان|خلصت|مخلص|نفذ|نفذت|صفر|ايه اللي خلص|اللي خلص/,
            /\b(out of stock|sold out|zero stock|no stock|ran out|run out)\b/,
        ],
        async run(ctx) {
            const Product = getModel('../inventory/product', 'Product');
            const { blockedWarehouses, scopedStock } = require('./chat.access');
            if (blockedWarehouses(ctx.tenant).length) {
                // answer from the stock this user may see
                const all = await scopedStock(ctx.tenant, await Product.find({ ...buildScopeFilter(ctx.tenant), isActive: true }).select('name sku stock').lean());
                const empty = all.filter((p) => (p.stock?.available ?? 0) <= 0).sort((a, b) => String(a.name).localeCompare(String(b.name)));
                return { products: empty.slice(0, 20), total: empty.length };
            }
            const filter = { ...buildScopeFilter(ctx.tenant), isActive: true, 'stock.available': { $lte: 0 } };
            const [products, total] = await Promise.all([
                Product.find(filter).select('name sku').sort({ name: 1 }).limit(20).lean(),
                Product.countDocuments(filter),
            ]);
            return { products, total };
        },
        reply(data, lang) {
            if (!data.total) {
                return lang === 'ar' ? 'مفيش أصناف خلصت. المخزون تمام.' : 'Nothing is out of stock.';
            }
            const lines = data.products.map((p) => `- ${p.name} (${p.sku})`);
            const more =
                data.total > data.products.length
                    ? lang === 'ar'
                        ? `\nو${fmt(data.total - data.products.length)} صنف تاني`
                        : `\nand ${fmt(data.total - data.products.length)} more`
                    : '';
            return `${lang === 'ar' ? `أصناف خلصت (${fmt(data.total)})` : `Out of stock (${fmt(data.total)})`}:\n${lines.join('\n')}${more}`;
        },
    },
];

module.exports = { intents };
