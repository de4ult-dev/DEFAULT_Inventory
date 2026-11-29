require('dotenv').config();
const mongoose = require('mongoose');
const productModule = require('./src/modules/inventory/product');
const Product = productModule.Product || productModule.default || productModule;
const { loadModel, embedPassage } = require('./src/shared/services/embedding.service');

async function main() {
    const uri = process.env.MONGO_URI;
    if (!uri) throw new Error('MONGO_URI is missing from .env');
    await mongoose.connect(uri);

    console.log('Loading model...');
    const ok = await loadModel();
    if (!ok) throw new Error('model did not load');

    const force = process.argv.includes('--all');
    const filter = force ? {} : { $or: [{ embedding: { $exists: false } }, { embedding: { $size: 0 } }] };
    const products = await Product.find(filter).select('name sku').lean();
    console.log(`Products to embed: ${products.length}`);

    let done = 0;
    for (const p of products) {
        const vec = await embedPassage(p.name);
        if (!vec) {
            console.log(`skip ${p.sku} (empty name)`);
            continue;
        }
        await Product.updateOne({ _id: p._id }, { $set: { embedding: vec } });
        done++;
        console.log(`embedded ${p.sku} - ${p.name}`);
    }
    console.log(`Done: ${done}/${products.length}`);
}

main()
    .catch((err) => {
        console.error('backfill failed:', err.message);
        process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
