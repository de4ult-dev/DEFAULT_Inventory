const Product = require('../inventory/product');
const { embedQuery, rankBySimilarity } = require('../../shared/services/embedding.service');
const { normalize, expandQuery, looseRegexSource, unitRegex } = require('./chat.dictionary');
const { blockedWarehouses, scopedStock } = require('./chat.access');

// How much better the best semantic match must be than the second one to answer directly
const CONFIDENT_GAP = Number(process.env.EMBED_CONFIDENT_GAP ?? 0.04);

const STAFF = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'SALES', 'WAREHOUSE', 'VIEWER'];

// Any Arabic letter means the reply is Arabic, otherwise English
function detectLang(text) {
    return /[\u0600-\u06FF]/.test(String(text ?? '')) ? 'ar' : 'en';
}

function escapeRegex(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// TODO: when multi-company is built, return { companyId: tenant.companyId } here.
function buildScopeFilter(tenant) {
    return {};
}

// Removes question words (Arabic and English) and keeps the product or customer name
function cleanQuery(text, stopWords) {
    return String(text ?? '')
        .replace(/[؟?!.,،:؛]/g, ' ')
        .split(/\s+/)
        .filter(Boolean)
        .filter((token) => !stopWords.has(normalize(token)))
        .join(' ');
}

const PRODUCT_STOP = new Set([
    'سعر', 'اسعار', 'بكام', 'بكم', 'كام', 'كم', 'ايه', 'اي', 'هو', 'هي', 'ده', 'دي', 'عن', 'في', 'من', 'لو',
    'مخزون', 'المخزون', 'رصيد', 'الرصيد', 'الصنف', 'صنف', 'منتج', 'المنتج', 'عندنا', 'عندكم', 'عندك',
    'متوفر', 'موجود', 'كميه', 'الكميه', 'قطعه', 'قطع', 'باقي', 'سمحت',
    'price', 'prices', 'of', 'the', 'a', 'an', 'how', 'much', 'many', 'is', 'are', 'what', 'whats', "what's",
    'do', 'does', 'we', 'you', 'have', 'got', 'in', 'stock', 'available', 'availability', 'quantity', 'qty',
    'for', 'show', 'me', 'check', 'product', 'item', 'sku', 'left', 'remaining', 'inventory', 'there', 'any',
    'please', 'cost',
]);

function fmt(n) {
    return Number(n ?? 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function fieldMatch(regexSource) {
    return {
        $or: [
            { name: { $regex: regexSource, $options: 'i' } },
            { sku: { $regex: regexSource, $options: 'i' } },
        ],
    };
}

async function runProductFind(tenant, extra) {
    return Product.find({ ...buildScopeFilter(tenant), isActive: true, ...extra })
        .select('name sku currency prices stock')
        .limit(5)
        .lean();
}

// Order: 1) dictionary-expanded regex (Arabic and English words together)
//        2) semantic search on stored embeddings as the fallback
async function findProducts(text, tenant) {
    const found = await findProductsUnscoped(text, tenant);
    if (!found.products || !found.products.length) return found;
    return { ...found, products: await scopedStock(tenant, found.products) };
}

async function findProductsUnscoped(text, tenant) {
    const query = cleanQuery(text, PRODUCT_STOP);
    if (!query) return { query: '', products: [], via: 'none' };

    const { units, groupUnits, semanticText } = expandQuery(query);

    // Attempts from strictest to loosest
    const attempts = [];
    if (groupUnits.length) {
        attempts.push(units.map((u) => fieldMatch(unitRegex(u)))); // every word must match
        if (units.length > groupUnits.length) attempts.push(groupUnits.map((u) => fieldMatch(unitRegex(u))));
    } else {
        attempts.push([fieldMatch(looseRegexSource(normalize(query)))]); // whole phrase
        if (units.length > 1) attempts.push(units.map((u) => fieldMatch(unitRegex(u))));
    }

    for (const conditions of attempts) {
        const products = await runProductFind(tenant, { $and: conditions });
        if (products.length) return { query, products, via: groupUnits.length ? 'dictionary' : 'regex' };
    }

    // Semantic fallback. embedQuery returns null while the model is still loading.
    let queryVec = null;
    try {
        queryVec = await embedQuery(semanticText ? semanticText : query);
    } catch (err) {
        console.error('[chat] semantic search failed:', err.message);
    }
    if (!queryVec) return { query, products: [], via: 'none' };

    const candidates = await Product.find({
        ...buildScopeFilter(tenant),
        isActive: true,
        'embedding.0': { $exists: true },
    })
        .select('name sku currency prices stock +embedding')
        .lean();

    // Top 3 by score (margin 1 keeps all three). Semantic-only results are low confidence
    // unless the best one clearly beats the second one, so by default we ask instead of answering.
    const ranked = rankBySimilarity(queryVec, candidates, { margin: 1, k: 3 });
    if (!ranked.length) return { query, products: [], via: 'none' };

    const gap = ranked.length >= 2 ? ranked[0].score - ranked[1].score : 0;
    const confident = ranked.length >= 2 && gap >= CONFIDENT_GAP;
    if (!confident) {
        // Only names are returned here, never prices or stock figures
        const suggestions = ranked.slice(0, 2).map((r) => ({ name: r.doc.name, sku: r.doc.sku }));
        return { query, products: [], suggestions, via: 'semantic_unsure' };
    }
    const { embedding, ...best } = ranked[0].doc;
    return { query, products: [best], via: 'semantic' };
}

const T = {
    askProduct: {
        ar: 'اكتب اسم المنتج أو الكود بعد الجملة، مثال: سعر شاشة',
        en: 'Add the product name or SKU after your question, e.g. price of monitor',
    },
    notFound: {
        ar: (q) => `ملقيتش منتج مطابق لـ "${q}".`,
        en: (q) => `No product found matching "${q}".`,
    },
    didYouMean: {
        ar: (names) => `تقصد ${names.map((n) => `"${n}"`).join(' ولا ')}؟ اكتب الاسم بالظبط وأرد عليك.`,
        en: (names) => `Did you mean ${names.map((n) => `"${n}"`).join(' or ')}? Type the exact name and I will answer.`,
    },
    similar: {
        ar: 'مفيش تطابق حرفي، دي أقرب النتايج:',
        en: 'No exact match, closest results:',
    },
};

function withSimilarNote(data, lang, lines) {
    return data.via === 'semantic' ? `${T.similar[lang]}\n${lines}` : lines;
}

const intents = [
    {
        id: 'low_stock',
        roles: STAFF,
        priority: 30,
        examples: [
            { ar: 'الأصناف الناقصة', en: 'low stock' },
            { ar: 'نشتري إيه', en: 'what should we reorder' },
        ],
        patterns: [
            /ناقص|نواقص|خلص|هيخلص|قارب|منخفض|نشتري|اقل من \d+/,
            /\b(low stock|out of stock|running low|running out|shortage|reorder|restock|need to (buy|order)|(below|under|less than) \d+)\b/,
        ],
        async run(ctx) {
            const m = ctx.normalized.match(/(\d+)/);
            const threshold = m ? Number(m[1]) : 5;
            // A user who may not see some warehouses is answered from the stock they may see, not the company total.
            const products = blockedWarehouses(ctx.tenant).length
                ? (await scopedStock(ctx.tenant, await Product.find({ ...buildScopeFilter(ctx.tenant), isActive: true }).select('name sku stock').lean()))
                    .filter((p) => (p.stock?.available ?? 0) <= threshold)
                    .sort((a, b) => (a.stock?.available ?? 0) - (b.stock?.available ?? 0))
                    .slice(0, 15)
                : await Product.find({
                    ...buildScopeFilter(ctx.tenant),
                    isActive: true,
                    'stock.available': { $lte: threshold },
                })
                    .select('name sku stock')
                    .sort({ 'stock.available': 1 })
                    .limit(15)
                    .lean();
            return { threshold, products };
        },
        reply(data, lang) {
            const th = fmt(data.threshold);
            if (!data.products.length) {
                return lang === 'ar'
                    ? `مفيش أصناف كميتها ${th} أو أقل. المخزون تمام.`
                    : `No products with ${th} or fewer in stock. Inventory looks fine.`;
            }
            if (lang === 'ar') {
                const lines = data.products.map((p) => `- ${p.name} (${p.sku}): المتاح ${fmt(p.stock.available)}`);
                return `الأصناف اللي كميتها ${th} أو أقل (${data.products.length}):\n${lines.join('\n')}`;
            }
            const lines = data.products.map((p) => `- ${p.name} (${p.sku}): available ${fmt(p.stock.available)}`);
            return `Products with ${th} or fewer in stock (${data.products.length}):\n${lines.join('\n')}`;
        },
    },
    {
        id: 'product_price',
        roles: STAFF,
        priority: 20,
        examples: [
            { ar: 'سعر شاشة', en: 'price of monitor' },
            { ar: 'بكام الكابل', en: 'how much is the cable' },
        ],
        patterns: [/سعر|اسعار|بكام|بكم/, /\b(price|prices|how much)\b/],
        async run(ctx) {
            return findProducts(ctx.text, ctx.tenant);
        },
        reply(data, lang) {
            if (!data.query) return T.askProduct[lang];
            if (data.via === 'semantic_unsure') return T.didYouMean[lang](data.suggestions.map((x) => x.name));
            if (!data.products.length) return T.notFound[lang](data.query);
            const L = lang === 'ar' ? ['كاش', 'آجل', 'جملة'] : ['Cash', 'Credit', 'Wholesale'];
            const lines = data.products
                .map((p) => {
                    const pr = p.prices ?? {};
                    return `${p.name} (${p.sku}): ${L[0]} ${fmt(pr.cash)} | ${L[1]} ${fmt(pr.credit)} | ${L[2]} ${fmt(pr.wholesale)} ${p.currency}`;
                })
                .join('\n');
            return withSimilarNote(data, lang, lines);
        },
    },
    {
        id: 'product_stock',
        roles: STAFF,
        priority: 10,
        examples: [
            { ar: 'مخزون شاشة', en: 'stock of monitor' },
            { ar: 'عندنا كام كابل', en: 'how many cables do we have' },
        ],
        patterns: [
            /مخزون|متوفر|موجود|عندنا|عندكم|كميه|كام قطعه|رصيد (ال)?صنف|باقي/,
            /\b(stock|in stock|available|availability|do we have|how many|quantity|qty|inventory|left)\b/,
        ],
        async run(ctx) {
            return findProducts(ctx.text, ctx.tenant);
        },
        reply(data, lang) {
            if (!data.query) return T.askProduct[lang];
            if (data.via === 'semantic_unsure') return T.didYouMean[lang](data.suggestions.map((x) => x.name));
            if (!data.products.length) return T.notFound[lang](data.query);
            const lines = data.products
                .map((p) =>
                    lang === 'ar'
                        ? `${p.name} (${p.sku}): سليم ${fmt(p.stock.available)}، تالف ${fmt(p.stock.damaged)}`
                        : `${p.name} (${p.sku}): good ${fmt(p.stock.available)}, damaged ${fmt(p.stock.damaged)}`
                )
                .join('\n');
            return withSimilarNote(data, lang, lines);
        },
    },
];

module.exports = { intents, normalize, detectLang, cleanQuery, escapeRegex, buildScopeFilter, fmt, STAFF };
