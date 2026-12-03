const { cleanQuery, buildScopeFilter, fmt, STAFF } = require('./chat.intents');
const { normalize, looseRegexSource } = require('./chat.dictionary');

const FINANCE_ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT'];
const CUSTOMER_ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'SALES'];
const STOCK_ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'SALES', 'WAREHOUSE'];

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

// Default period is this month. Same wording as batch 3.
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

const STATEMENT_STOP = new Set([
    'فواتير', 'فاتوره', 'كشف', 'حساب', 'العميل', 'عميل', 'بتاع', 'بتاعه', 'بتاعت', 'عن', 'ل', 'لعميل',
    'invoices', 'invoice', 'statement', 'of', 'for', 'the', 'customer', 'client', 'account', 'show', 'me',
    'all', 'please', 'unpaid', 'paid',
]);

// Invoice ids in a period, ignoring cancelled ones. Used by the product questions.
async function invoiceIdsSince(tenant, from) {
    const Invoice = getModel('../invoices/invoice', 'Invoice');
    const rows = await Invoice.find({
        ...buildScopeFilter(tenant),
        status: { $ne: 'CANCELLED' },
        date: { $gte: from },
    })
        .select('_id')
        .lean();
    return rows.map((r) => r._id);
}

async function soldQuantities(invoiceIds) {
    if (!invoiceIds.length) return [];
    const InvoiceItem = getModel('../invoices/invoiceItems', 'InvoiceItem');
    return InvoiceItem.aggregate([
        { $match: { invoiceId: { $in: invoiceIds } } },
        {
            $group: {
                _id: '$productId',
                name: { $first: '$nameSnapshot' },
                sku: { $first: '$skuSnapshot' },
                qty: { $sum: '$quantity' },
            },
        },
    ]);
}

const intents = [
    {
        id: 'customer_statement',
        roles: CUSTOMER_ROLES,
        priority: 31,
        examples: [
            { ar: 'كشف حساب أحمد', en: 'statement for Ahmed' },
            { ar: 'فواتير العميل أحمد', en: 'invoices of customer Ahmed' },
        ],
        patterns: [
            /كشف حساب|فواتير (ال)?عميل/,
            /^فواتير (?!(ال)?(مش|غير|متاخر|مستحق|اليوم|النهارده|الاسبوع|الشهر|لسه|اخر|احدث)(\s|$))\S+/,
            /\b(statement (for|of)|invoices (of|for) (customer |client )?\S+|customer invoices)\b/,
        ],
        async run(ctx) {
            const Customer = getModel('../customers/customer', 'Customer');
            const Invoice = getModel('../invoices/invoice', 'Invoice');
            const query = cleanQuery(ctx.text, STATEMENT_STOP);
            if (!query) return { query: '', customers: [], invoices: [] };
            const customers = await Customer.find({
                ...buildScopeFilter(ctx.tenant),
                isActive: true,
                name: { $regex: looseRegexSource(normalize(query)), $options: 'i' },
            })
                .select('name balances creditBalances')
                .limit(4)
                .lean();
            if (customers.length !== 1) return { query, customers, invoices: [] };
            const invoices = await Invoice.find({ ...buildScopeFilter(ctx.tenant), customerId: customers[0]._id })
                .select('number date totals paidAmount remainingAmount status')
                .sort({ date: -1, createdAt: -1 })
                .limit(10)
                .lean();
            return { query, customers, invoices };
        },
        reply(data, lang) {
            if (!data.query) {
                return lang === 'ar'
                    ? 'اكتب اسم العميل، مثال: كشف حساب أحمد'
                    : 'Add the customer name, e.g. statement for Ahmed';
            }
            if (!data.customers.length) {
                return lang === 'ar'
                    ? `ملقيتش عميل باسم "${data.query}". اكتب الاسم زي ما هو متسجل.`
                    : `No customer found named "${data.query}". Type the name as it is saved.`;
            }
            if (data.customers.length > 1) {
                const names = data.customers.map((c) => `- ${c.name}`).join('\n');
                return lang === 'ar'
                    ? `في أكتر من عميل بالاسم ده، اكتب الاسم أدق:\n${names}`
                    : `More than one customer matches, be more specific:\n${names}`;
            }
            const c = data.customers[0];
            const b = c.balances ?? {};
            const head =
                lang === 'ar'
                    ? `${c.name}: عليه ${fmt(b.usd)} دولار و${fmt(b.kz)} كوانزا`
                    : `${c.name}: owes ${fmt(b.usd)} USD and ${fmt(b.kz)} Kz`;
            if (!data.invoices.length) {
                return `${head}\n${lang === 'ar' ? 'مفيش فواتير ليه.' : 'No invoices for this customer.'}`;
            }
            const lines = data.invoices.map((i) => {
                const t = i.totals ?? {};
                const p = i.paidAmount ?? {};
                const r = i.remainingAmount ?? {};
                return lang === 'ar'
                    ? `- ${i.number} | ${dateText(i.date)} | ${statusText(i.status, 'ar')} | إجمالي ${fmt(t.usd)}$ ${fmt(t.kz)}Kz | مدفوع ${fmt(p.usd)}$ ${fmt(p.kz)}Kz | متبقي ${fmt(r.usd)}$ ${fmt(r.kz)}Kz`
                    : `- ${i.number} | ${dateText(i.date)} | ${statusText(i.status, 'en')} | total ${fmt(t.usd)}$ ${fmt(t.kz)}Kz | paid ${fmt(p.usd)}$ ${fmt(p.kz)}Kz | remaining ${fmt(r.usd)}$ ${fmt(r.kz)}Kz`;
            });
            return `${head}\n${lang === 'ar' ? 'آخر 10 فواتير' : 'Last 10 invoices'}:\n${lines.join('\n')}`;
        },
    },
    {
        id: 'expenses_summary',
        roles: FINANCE_ROLES,
        priority: 30,
        examples: [
            { ar: 'مصاريف الشهر', en: 'expenses this month' },
            { ar: 'مصاريف النهارده', en: 'expenses today' },
        ],
        patterns: [/مصاريف|مصروفات|مصروف/, /\b(expenses?|spending)\b/],
        async run(ctx) {
            const Expense = getModel('../expenses/expense', 'Expense');
            const { from, key } = periodFrom(ctx.normalized);
            const rows = await Expense.aggregate([
                { $match: { ...buildScopeFilter(ctx.tenant), status: 'POSTED', date: { $gte: from } } },
                {
                    $group: {
                        _id: { currency: '$currency', category: '$category' },
                        count: { $sum: 1 },
                        total: { $sum: '$amount' },
                    },
                },
            ]);
            return { key, rows };
        },
        reply(data, lang) {
            const label = PERIOD_LABEL[data.key][lang];
            if (!data.rows.length) return lang === 'ar' ? `مفيش مصاريف ${label}.` : `No expenses ${label}.`;
            const totals = {};
            let count = 0;
            for (const r of data.rows) {
                totals[r._id.currency] = (totals[r._id.currency] ?? 0) + r.total;
                count += r.count;
            }
            const sum = Object.entries(totals)
                .map(([cur, v]) => `${fmt(v)} ${cur}`)
                .join(' + ');
            const top = [...data.rows]
                .sort((a, b) => b.total - a.total)
                .slice(0, 5)
                .map((r) => `- ${r._id.category}: ${fmt(r.total)} ${r._id.currency}`)
                .join('\n');
            if (lang === 'ar') {
                return `مصاريف ${label}: ${fmt(count)} مصروف\nالإجمالي: ${sum}\nأكبر البنود:\n${top}`;
            }
            return `Expenses ${label}: ${fmt(count)} ${count === 1 ? 'expense' : 'expenses'}\nTotal: ${sum}\nBiggest categories:\n${top}`;
        },
    },
    {
        id: 'best_sellers',
        roles: STOCK_ROLES,
        priority: 31,
        examples: [
            { ar: 'أكتر الأصناف مبيعًا', en: 'best selling products' },
            { ar: 'أكتر 3 أصناف اتباعت الأسبوع ده', en: 'top 3 products this week' },
        ],
        patterns: [
            /(اكتر|اعلي|افضل) (\d+ )?(ال)?(اصناف|منتجات|صنف|منتج)|الاكثر مبيعا|اكتر .*(اتباع|بيع)/,
            /\b(best sellers?|best selling|top selling|most sold|top (\d+ )?(products|items))\b/,
        ],
        async run(ctx) {
            const { from, key } = periodFrom(ctx.normalized);
            const n = countFrom(ctx.normalized, 5, 10);
            const rows = await soldQuantities(await invoiceIdsSince(ctx.tenant, from));
            rows.sort((a, b) => b.qty - a.qty);
            return { key, rows: rows.slice(0, n) };
        },
        reply(data, lang) {
            const label = PERIOD_LABEL[data.key][lang];
            if (!data.rows.length) return lang === 'ar' ? `مفيش مبيعات ${label}.` : `No sales ${label}.`;
            const lines = data.rows.map((r, idx) =>
                lang === 'ar'
                    ? `${idx + 1}) ${r.name} (${r.sku}): اتباع ${fmt(r.qty)}`
                    : `${idx + 1}) ${r.name} (${r.sku}): sold ${fmt(r.qty)}`
            );
            return `${lang === 'ar' ? `أكتر الأصناف مبيعًا (${label})` : `Best selling products (${label})`}:\n${lines.join('\n')}`;
        },
    },
    {
        id: 'reorder_list',
        roles: STOCK_ROLES,
        priority: 36,
        examples: [
            { ar: 'قائمة الشراء', en: 'reorder list' },
            { ar: 'نشتري إيه', en: 'what should we reorder' },
        ],
        patterns: [
            /قايمه (ال)?شراء|قائمه (ال)?شراء|نشتري ايه|نطلب ايه|اطلب ايه|محتاجين نشتري/,
            /\b(reorder list|shopping list|purchase list|what (should|do) we (reorder|order|buy)|what to (buy|order|reorder))\b/,
        ],
        async run(ctx) {
            const Product = getModel('../inventory/product', 'Product');
            const { blockedWarehouses, scopedStock } = require('./chat.access');
            const m = ctx.normalized.match(/(\d+)/);
            const threshold = m ? Number(m[1]) : 5;
            // a user who may not see some warehouses is answered from the stock they may see
            const products = blockedWarehouses(ctx.tenant).length
                ? (await scopedStock(ctx.tenant, await Product.find({ ...buildScopeFilter(ctx.tenant), isActive: true }).select('name sku stock').lean()))
                    .filter((p) => (p.stock?.available ?? 0) <= threshold)
                    .slice(0, 50)
                : await Product.find({
                    ...buildScopeFilter(ctx.tenant),
                    isActive: true,
                    'stock.available': { $lte: threshold },
                })
                    .select('name sku stock')
                    .limit(50)
                    .lean();
            const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
            const sold = await soldQuantities(await invoiceIdsSince(ctx.tenant, since));
            const soldBy = new Map(sold.map((s) => [String(s._id), s.qty]));
            const rows = products
                .map((p) => ({ ...p, sold30: soldBy.get(String(p._id)) ?? 0 }))
                .sort((a, b) => b.sold30 - a.sold30 || a.stock.available - b.stock.available)
                .slice(0, 15);
            return { threshold, rows };
        },
        reply(data, lang) {
            const th = fmt(data.threshold);
            if (!data.rows.length) {
                return lang === 'ar'
                    ? `مفيش أصناف كميتها ${th} أو أقل. مفيش حاجة محتاجة شراء.`
                    : `No products with ${th} or fewer in stock. Nothing to reorder.`;
            }
            const lines = data.rows.map((p) =>
                lang === 'ar'
                    ? `- ${p.name} (${p.sku}): المتاح ${fmt(p.stock.available)} | اتباع آخر 30 يوم ${fmt(p.sold30)}`
                    : `- ${p.name} (${p.sku}): available ${fmt(p.stock.available)} | sold last 30 days ${fmt(p.sold30)}`
            );
            return `${lang === 'ar' ? `قائمة الشراء، الأعلى مبيعًا الأول (كمية ${th} أو أقل)` : `Reorder list, best sellers first (${th} or fewer in stock)`}:\n${lines.join('\n')}`;
        },
    },
];

module.exports = { intents };
