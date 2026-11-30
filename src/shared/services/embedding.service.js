const path = require('path');

const MODEL_ID = 'Xenova/multilingual-e5-base';
const CACHE_DIR = process.env.EMBED_CACHE_DIR || path.resolve(__dirname, '../../../.model-cache');

// Ranking knobs (starting values, tune them from real tests)
const MIN_SCORE = Number(process.env.EMBED_MIN_SCORE || 0.78);
const MARGIN = Number(process.env.EMBED_MARGIN || 0.01);
const TOP_K = Number(process.env.EMBED_TOP_K || 5);

let extractor = null;
let loadPromise = null;
let loadError = null;

function loadModel() {
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
        const { pipeline, env } = await import('@huggingface/transformers');
        env.cacheDir = CACHE_DIR;
        extractor = await pipeline('feature-extraction', MODEL_ID, { dtype: 'int8' });
        return true;
    })().catch((err) => {
        loadError = err;
        loadPromise = null;
        console.error('[embedding] model failed to load:', err.message);
        return false;
    });
    return loadPromise;
}

// Call once at server start. Does not block: the port opens right away.
function startEmbeddingModel() {
    const t0 = Date.now();
    loadModel().then((ok) => {
        if (ok) console.log(`[embedding] model ready in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    });
}

function isReady() {
    return extractor !== null;
}

async function embed(text) {
    const out = await extractor(text, { pooling: 'mean', normalize: true });
    return Array.from(out.data);
}

// Returns null when the model is not ready, so callers fall back to regex only
async function embedQuery(text) {
    if (!isReady() || !String(text || '').trim()) return null;
    return embed('query: ' + String(text).trim());
}

async function embedPassage(text) {
    if (!isReady() || !String(text || '').trim()) return null;
    return embed('passage: ' + String(text).trim());
}

function dot(a, b) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
}

// docs: [{ embedding: number[], ...anything }]. Vectors are normalized, so dot = cosine.
// Keeps results within MARGIN of the best score, at least MIN_SCORE, up to TOP_K.
function rankBySimilarity(queryVec, docs, opts = {}) {
    const minScore = opts.minScore ?? MIN_SCORE;
    const margin = opts.margin ?? MARGIN;
    const k = opts.k ?? TOP_K;

    const scored = [];
    for (const d of docs) {
        if (!d.embedding || d.embedding.length !== queryVec.length) continue;
        scored.push({ doc: d, score: dot(queryVec, d.embedding) });
    }
    scored.sort((a, b) => b.score - a.score);
    if (process.env.EMBED_DEBUG === '1') {
        const line = scored
            .slice(0, 6)
            .map((x) => `${x.doc.name ?? x.doc.sku}=${x.score.toFixed(4)}`)
            .join(' | ');
        console.log(`[embedding] scores: ${line} (min ${minScore}, margin ${margin})`);
    }
    if (!scored.length) return [];

    const best = scored[0].score;
    if (best < minScore) return [];
    return scored.filter((x) => x.score >= best - margin).slice(0, k);
}

module.exports = {
    MODEL_ID,
    startEmbeddingModel,
    loadModel,
    isReady,
    embedQuery,
    embedPassage,
    rankBySimilarity,
};
