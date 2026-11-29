// chat.context.js
// 1) Remembers the last customer and the last product each user asked about (in memory, 30 minutes).
// 2) Rewrites short follow-ups ("وفواتيره", "سعره", "his invoices") into a full question with that name.
// 3) Suggests the closest commands when a question is not understood.
// Nothing here touches the database. Memory resets when the server restarts.
const { normalize } = require('./chat.dictionary');

const TTL_MS = 30 * 60 * 1000;
const MAX_USERS = 1000;
const memory = new Map(); // userId -> { customer, product, at }

function key(userId) {
    return String(userId ?? '');
}

function getMemory(userId) {
    const k = key(userId);
    const m = memory.get(k);
    if (!m) return null;
    if (Date.now() - m.at > TTL_MS) {
        memory.delete(k);
        return null;
    }
    return m;
}

// Called after an intent answered. Remembers only when exactly one clear match was found.
function remember(userId, data) {
    if (!userId || !data) return;
    const customer = Array.isArray(data.customers) && data.customers.length === 1 ? data.customers[0] : null;
    const product =
        Array.isArray(data.products) && data.products.length === 1 && data.products[0].sku && data.via !== 'semantic_unsure'
            ? data.products[0]
            : null;
    if (!customer?.name && !product) return;

    const k = key(userId);
    const old = getMemory(userId) || {};
    if (memory.size >= MAX_USERS && !memory.has(k)) memory.delete(memory.keys().next().value);
    memory.set(k, {
        customer: customer?.name ? { name: customer.name } : old.customer || null,
        product: product ? { name: product.name, sku: product.sku } : old.product || null,
        at: Date.now(),
    });
}

// Follow-up shapes. Each one needs a customer or a product from memory.
const FOLLOW_UPS = [
    {
        need: 'customer',
        test: (n) =>
            /^(و|طب و|طيب و|و ?كمان )?\s*(الفواتير|فواتير(ه|ها|هم)?)$/.test(n) ||
            /^(و|طب و|طيب و)?\s*كشف (الحساب|حسابه|حسابها)$/.test(n) ||
            /^(and |what about |show )?(his|her|their) (invoices?|statement)$/.test(n),
        build: (name, lang) => (lang === 'ar' ? `كشف حساب ${name}` : `statement for ${name}`),
    },
    {
        need: 'customer',
        test: (n) =>
            /^(و|طب و|طيب و)?\s*(رصيد(ه|ها)?|مديونيت(ه|ها)|الرصيد|عليه كام|عليها كام|عليه كم)$/.test(n) ||
            /^(and |what about )?(his|her|their) (balance|debt)$/.test(n) ||
            /^(and )?how much (does )?(he|she) owe$/.test(n),
        build: (name, lang) => (lang === 'ar' ? `رصيد العميل ${name}` : `balance of customer ${name}`),
    },
    {
        need: 'product',
        test: (n) =>
            /^(و|طب و|طيب و)?\s*(سعر(ه|ها)?|السعر|بكام(ه|ها)?|بكم)$/.test(n) ||
            /^(and |what about )?(its|the|his) (price|cost)$/.test(n) ||
            /^(and )?how much (is it|does it cost)$/.test(n),
        build: (p, lang) => (lang === 'ar' ? `سعر ${p.sku}` : `price of ${p.sku}`),
    },
    {
        need: 'product',
        test: (n) =>
            /^(و|طب و|طيب و)?\s*(مخزون(ه|ها)?|المخزون|كميت(ه|ها)|الكميه|باقي (منه|منها)|متوفر|موجود)$/.test(n) ||
            /^(and |what about )?(its|the) (stock|quantity|qty)$/.test(n) ||
            /^(and )?how many (are )?left$/.test(n) ||
            /^(and )?is it (in stock|available)$/.test(n),
        build: (p, lang) => (lang === 'ar' ? `مخزون ${p.sku}` : `stock of ${p.sku}`),
    },
];

// Returns the rewritten text, or null when this is not a follow-up or nothing is remembered.
function resolveFollowUp(text, userId, lang) {
    const n = normalize(text).replace(/[؟?!.,،]/g, '').trim();
    if (!n || n.split(' ').length > 5) return null;
    const mem = getMemory(userId);
    if (!mem) return null;
    for (const f of FOLLOW_UPS) {
        if (!f.test(n)) continue;
        if (f.need === 'customer' && mem.customer) return f.build(mem.customer.name, lang);
        if (f.need === 'product' && mem.product) return f.build(mem.product, lang);
    }
    return null;
}

// ---------- closest-command suggestions ----------
const NOISE = new Set([
    'ال', 'في', 'من', 'عن', 'ايه', 'كام', 'مين', 'لو', 'ده', 'دي', 'هو', 'هي', 'عايز', 'عاوز', 'اعرف', 'قولي',
    'the', 'of', 'for', 'and', 'what', 'whats', 'who', 'how', 'show', 'me', 'is', 'are', 'do', 'we', 'you', 'to',
    'have', 'our', 'can', 'please', 'tell', 'give', 'list', 'any', 'all', 'with', 'that', 'this',
]);

function tokens(text) {
    return normalize(text)
        .replace(/[^a-z0-9\u0621-\u064A\s]/g, ' ')
        .split(' ')
        .map((t) => (t.startsWith('ال') && t.length > 4 ? t.slice(2) : t))
        .filter((t) => t.length >= 3 && !NOISE.has(t));
}

function editDistance(a, b) {
    if (Math.abs(a.length - b.length) > 2) return 3;
    const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) dp[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        }
    }
    return dp[a.length][b.length];
}

function tokenScore(t, kw) {
    if (t === kw) return 1;
    if (t.length >= 4 && kw.length >= 4 && (t.startsWith(kw) || kw.startsWith(t))) return 0.8;
    const limit = t.length >= 7 ? 2 : t.length >= 4 ? 1 : 0;
    return limit && editDistance(t, kw) <= limit ? 0.7 : 0;
}

// Keywords of an intent: its example sentences plus the words found inside its patterns
const keywordCache = new Map();
function keywordsOf(intent) {
    if (keywordCache.has(intent.id)) return keywordCache.get(intent.id);
    const words = new Set();
    for (const ex of intent.examples || []) for (const lang of Object.keys(ex)) tokens(ex[lang]).forEach((w) => words.add(w));
    for (const p of intent.patterns || []) {
        const src = String(p.source).replace(/\\[a-zA-Z]|\(\?[:!=<]+/g, ' ');
        tokens(src).forEach((w) => words.add(w));
    }
    const list = [...words];
    keywordCache.set(intent.id, list);
    return list;
}

// Returns up to `max` example sentences of the closest intents this role may use.
function suggest(text, intents, role, lang, max = 3) {
    const toks = tokens(text);
    if (!toks.length) return [];
    const scored = [];
    for (const intent of intents) {
        if (!intent.roles.includes(role)) continue;
        const kws = keywordsOf(intent);
        let score = 0;
        for (const t of toks) {
            let best = 0;
            for (const kw of kws) best = Math.max(best, tokenScore(t, kw));
            score += best;
        }
        if (score >= 0.7) scored.push({ intent, score });
    }
    scored.sort((a, b) => b.score - a.score || b.intent.priority - a.intent.priority);
    return scored.slice(0, max).map((s) => s.intent.examples[0][lang]);
}

module.exports = { remember, resolveFollowUp, suggest, _memory: memory };
