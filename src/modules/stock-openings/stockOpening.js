const mongoose = require('mongoose');

// Temporary number prefix. The real numbering format is Ahmed's decision (held): change it here only.
const STOCK_OPENING_PREFIX = 'OS';

const itemSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    skuSnapshot: { type: String, default: '' },
    nameSnapshot: { type: String, default: '' },
    quantity: { type: Number, required: true, min: 0 },
    // In the product's own currency. Never converted.
    unitCost: { type: Number, required: true, min: 0 },
    currency: { type: String, enum: ['USD', 'Kz'], default: 'Kz' },
  },
  { _id: false }
);

// Opening stock: goods that were already in a warehouse when the system started.
// DRAFT has no number and no stock effect; the number is taken when it is posted.
const stockOpeningSchema = new mongoose.Schema(
  {
    number: { type: String, trim: true, default: null },
    // The reference typed on the document, kept beside the number the system gives it when posted.
    reference: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['DRAFT', 'POSTED', 'CANCELLED'], default: 'DRAFT', index: true },
    // null = main warehouse
    warehouseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Warehouse', default: null },
    items: { type: [itemSchema], default: [] },
    date: { type: Date, default: null },
    notes: { type: String, trim: true, default: '' },
    postedAt: { type: Date, default: null },
    cancelReason: { type: String, trim: true, default: '' },
    cancelledAt: { type: Date, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);
stockOpeningSchema.index({ number: 1 }, { unique: true, partialFilterExpression: { number: { $type: 'string' } } });

module.exports = mongoose.model('StockOpening', stockOpeningSchema);
module.exports.STOCK_OPENING_PREFIX = STOCK_OPENING_PREFIX;
