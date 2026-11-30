const { cleanQuery, escapeRegex, buildScopeFilter, fmt } = require('./chat.intents');
const { normalize, looseRegexSource } = require('./chat.dictionary');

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

const CUSTOMER_STOP = new Set([
    'رصيد', 'حساب', 'العميل', 'عميل', 'مديونيه', 'مديونية', 'عليه', 'عليها', 'كام', 'ايه', 'هو', 'هي',
    'بتاع', 'بتاعه', 'مين', 'كم', 'له', 'ليه', 'لو', 'سمحت',
    'balance', 'of', 'the', 'customer', 'client', 'account', 'owes', 'owe', 'how', 'much', 'does', 'do',
    'what', 'whats', "what's", 'is', 'for', 'show', 'me', 'check', 'debt', 'due', 'has', 'have', 'please',
]);

function periodFrom(normalized) {
    const now = new Date();
    if (/شهر|month/.test(normalized)) {
        return { from: new Date(now.getFullYear(), now.getMonth(), 1), key: 'month' };
    }
    if (/اسبوع|week/.test(normalized)) {
        return { from: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6), key: 'week' };
    }
    return { from: new Date(now.getFullYear(), now.getMonth(), now.getDate()), key: 'today' };
}

const PERIOD_LABEL = {
    today: { ar: 'النهارده', en: 'today' },
    month: { ar: 'الشهر ده', en: 'this month' },
    week: { ar: 'آخر 7 أيام', en: 'the last 7 days' },
};

const intents = [
    {
        id: 'customer_balance',
        roles: CUSTOMER_ROLES,
        priority: 25,
        examples: [
            { ar: 'رصيد العميل أحمد', en: 'balance of customer Ahmed' },
            { ar: 'أحمد عليه كام', en: 'how much does Ahmed owe' },
        ],
        patterns: [
            /مديونيه|عليه كام|عليها كام|(رصيد|حساب) (ال)?عميل|رصيد (?!(ال)?(صنف|خزنه|خزن|خزينه|منتج|مخزون))\S/,
            /\b(customer balance|balance of|owes|owe|client balance|account balance|debt of)\b/,
        ],
        async run(ctx) {
            const Customer = getModel('../customers/customer', 'Customer');
            const query = cleanQuery(ctx.text, CUSTOMER_STOP);
            if (!query) return { query: '', customers: [] };
            const customers = await Customer.find({
                ...buildScopeFilter(ctx.tenant),
                isActive: true,
                name: { $regex: looseRegexSource(normalize(query)), $options: 'i' },
            })
                .select('name balances creditBalances creditLimits')
                .limit(3)
                .lean();
            return { query, customers };
        },
        reply(data, lang) {
            if (!data.query) {
                return lang === 'ar'
                    ? 'اكتب اسم العميل، مثال: رصيد العميل أحمد'
                    : 'Add the customer name, e.g. balance of customer Ahmed';
            }
            if (!data.customers.length) {
                return lang === 'ar'
                    ? `ملقيتش عميل باسم "${data.query}". اكتب الاسم زي ما هو متسجل.`
                    : `No customer found named "${data.query}". Type the name as it is saved.`;
            }
            return data.customers
                .map((c) => {
                    const b = c.balances ?? {};
                    const cr = c.creditBalances ?? {};
                    const hasCredit = (cr.usd ?? 0) > 0 || (cr.kz ?? 0) > 0;
                    if (lang === 'ar') {
                        let line = `${c.name}: عليه ${fmt(b.usd)} دولار و${fmt(b.kz)} كوانزا`;
                        if (hasCredit) line += ` | وليه رصيد عندنا ${fmt(cr.usd)} دولار و${fmt(cr.kz)} كوانزا`;
                        return line;
                    }
                    let line = `${c.name}: owes ${fmt(b.usd)} USD and ${fmt(b.kz)} Kz`;
                    if (hasCredit) line += ` | credit with us ${fmt(cr.usd)} USD and ${fmt(cr.kz)} Kz`;
                    return line;
                })
                .join('\n');
        },
    },
    {
        id: 'cashbox_balance',
        roles: FINANCE_ROLES,
        priority: 27,
        examples: [
            { ar: 'رصيد الخزنة', en: 'cashbox balance' },
            { ar: 'كام في الخزنة', en: 'how much cash do we have' },
        ],
        patterns: [
            /خزنه|خزن|خزينه|سيوله|كاش معانا/,
            /\b(cashbox|cash box|cash balance|treasury|cash on hand|cash do we have)\b/,
        ],
        async run(ctx) {
            const Cashbox = getModel('../treasury/cashbox', 'Cashbox');
            const cashboxes = await Cashbox.find({ ...buildScopeFilter(ctx.tenant), isActive: true })
                .select('name currency balance')
                .lean();
            return { cashboxes };
        },
        reply(data, lang) {
            if (!data.cashboxes.length) return lang === 'ar' ? 'مفيش خزن مسجلة.' : 'No cashboxes found.';
            const totals = {};
            const lines = data.cashboxes.map((c) => {
                totals[c.currency] = (totals[c.currency] ?? 0) + (c.balance ?? 0);
                return `- ${c.name}: ${fmt(c.balance)} ${c.currency}`;
            });
            const sum = Object.entries(totals)
                .map(([cur, v]) => `${fmt(v)} ${cur}`)
                .join(' + ');
            return `${lines.join('\n')}\n${lang === 'ar' ? 'الإجمالي' : 'Total'}: ${sum}`;
        },
    },
    {
        id: 'sales_summary',
        roles: FINANCE_ROLES,
        priority: 25,
        examples: [
            { ar: 'مبيعات النهارده', en: 'sales today' },
            { ar: 'مبيعات الشهر', en: 'sales this month' },
        ],
        patterns: [/مبيعات|بعنا|ايراد|إيراد/, /\b(sales|revenue|sold|turnover)\b/],
        async run(ctx) {
            const Invoice = getModel('../invoices/invoice', 'Invoice');
            const { from, key } = periodFrom(ctx.normalized);
            const [row] = await Invoice.aggregate([
                { $match: { ...buildScopeFilter(ctx.tenant), status: { $ne: 'CANCELLED' }, date: { $gte: from } } },
                {
                    $group: {
                        _id: null,
                        count: { $sum: 1 },
                        usd: { $sum: '$totals.usd' },
                        kz: { $sum: '$totals.kz' },
                        paidUsd: { $sum: '$paidAmount.usd' },
                        paidKz: { $sum: '$paidAmount.kz' },
                    },
                },
            ]);
            return { key, row: row ?? { count: 0, usd: 0, kz: 0, paidUsd: 0, paidKz: 0 } };
        },
        reply(data, lang) {
            const r = data.row;
            const label = PERIOD_LABEL[data.key][lang];
            if (!r.count) return lang === 'ar' ? `مفيش مبيعات ${label}.` : `No sales ${label}.`;
            if (lang === 'ar') {
                return `مبيعات ${label}: ${fmt(r.count)} فاتورة\nالإجمالي: ${fmt(r.usd)} دولار و${fmt(r.kz)} كوانزا\nالمدفوع: ${fmt(r.paidUsd)} دولار و${fmt(r.paidKz)} كوانزا`;
            }
            return `Sales ${label}: ${fmt(r.count)} invoices\nTotal: ${fmt(r.usd)} USD and ${fmt(r.kz)} Kz\nPaid: ${fmt(r.paidUsd)} USD and ${fmt(r.paidKz)} Kz`;
        },
    },
    {
        id: 'unpaid_invoices',
        roles: CUSTOMER_ROLES,
        priority: 28,
        examples: [
            { ar: 'فواتير مش مدفوعة', en: 'unpaid invoices' },
            { ar: 'المتأخرات', en: 'overdue invoices' },
        ],
        patterns: [
            /غير مدفوع|مش مدفوع|متاخر|مستحق|لسه مدفعوش|متبقي/,
            /\b(unpaid|overdue|outstanding|due invoices|not paid)\b/,
        ],
        async run(ctx) {
            const Invoice = getModel('../invoices/invoice', 'Invoice');
            const match = { ...buildScopeFilter(ctx.tenant), status: { $in: ['UNPAID', 'PARTIAL'] } };
            const [oldest, sumRows] = await Promise.all([
                Invoice.find(match)
                    .select('number customerNameSnapshot date remainingAmount')
                    .sort({ date: 1 })
                    .limit(5)
                    .lean(),
                Invoice.aggregate([
                    { $match: match },
                    {
                        $group: {
                            _id: null,
                            count: { $sum: 1 },
                            usd: { $sum: '$remainingAmount.usd' },
                            kz: { $sum: '$remainingAmount.kz' },
                        },
                    },
                ]),
            ]);
            return { oldest, sum: sumRows[0] ?? { count: 0, usd: 0, kz: 0 } };
        },
        reply(data, lang) {
            if (!data.sum.count) return lang === 'ar' ? 'مفيش فواتير غير مدفوعة.' : 'No unpaid invoices.';
            const lines = data.oldest.map((i) => {
                const d = new Date(i.date).toISOString().slice(0, 10);
                const r = i.remainingAmount ?? {};
                return lang === 'ar'
                    ? `- ${i.number} | ${i.customerNameSnapshot} | ${d} | متبقي ${fmt(r.usd)} دولار و${fmt(r.kz)} كوانزا`
                    : `- ${i.number} | ${i.customerNameSnapshot} | ${d} | remaining ${fmt(r.usd)} USD and ${fmt(r.kz)} Kz`;
            });
            if (lang === 'ar') {
                return `فواتير غير مدفوعة: ${fmt(data.sum.count)}، المتبقي ${fmt(data.sum.usd)} دولار و${fmt(data.sum.kz)} كوانزا\nأقدم 5:\n${lines.join('\n')}`;
            }
            return `Unpaid invoices: ${fmt(data.sum.count)}, remaining ${fmt(data.sum.usd)} USD and ${fmt(data.sum.kz)} Kz\nOldest 5:\n${lines.join('\n')}`;
        },
    },
];

module.exports = { intents };
