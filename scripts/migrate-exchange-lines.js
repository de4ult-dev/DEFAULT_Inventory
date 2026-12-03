// Fills the line arrays on exchanges and drafts that were made before lines existed.
// Safe to run twice: it only touches documents whose line arrays are still empty, and it never changes a total,
// a quantity or a price.
//   node scripts/migrate-exchange-lines.js [--dry-run]
const mongoose = require('mongoose');

async function run({ dryRun = false, log = console.log } = {}) {
  const ProductExchange = require('../src/modules/exchanges/productExchange');
  const ExchangeDraft = require('../src/modules/exchanges/exchangeDraft');

  const exchanges = await ProductExchange.find({
    $and: [
      { $or: [{ outgoingLines: { $exists: false } }, { outgoingLines: { $size: 0 } }] },
      { outgoing: { $ne: null } },
    ],
  });
  const drafts = await ExchangeDraft.find({
    $and: [
      { $or: [{ givenLines: { $exists: false } }, { givenLines: { $size: 0 } }] },
      { toProductId: { $ne: null } },
    ],
  });

  log(`exchanges to migrate: ${exchanges.length}`);
  log(`drafts to migrate: ${drafts.length}`);

  if (!dryRun) {
    for (const x of exchanges) {
      const given = x.outgoing ? [{ ...x.outgoing.toObject() }] : [];
      const taken = x.incoming ? [{ ...x.incoming.toObject() }] : [];
      // An old side has no unit price: it keeps printing at its cost, which is what it printed before.
      for (const l of [...given, ...taken]) if (l.unitPrice === undefined) l.unitPrice = null;
      await ProductExchange.updateOne({ _id: x._id }, { $set: { outgoingLines: given, incomingLines: taken } });
    }
    for (const d of drafts) {
      const given = [{ productId: d.toProductId, quantity: d.quantity, unitPrice: null, stockBucket: 'AVAILABLE' }];
      const taken = [{ productId: d.fromProductId, quantity: d.fromQuantity || d.quantity, unitPrice: null, stockBucket: d.fromBucket || 'AVAILABLE' }];
      await ExchangeDraft.updateOne({ _id: d._id }, { $set: { givenLines: given, takenLines: taken } });
    }
    log('done');
  }
  return { exchanges: exchanges.length, drafts: drafts.length, dryRun };
}

if (require.main === module) {
  const dryRun = process.argv.includes('--dry-run');
  (async () => {
    await mongoose.connect(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/default_inventory');
    try {
      await run({ dryRun });
    } finally {
      await mongoose.disconnect();
    }
  })().catch((e) => { console.error(e); process.exit(1); });
}

module.exports = { run };
