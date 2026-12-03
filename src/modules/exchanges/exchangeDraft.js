const mongoose = require('mongoose');

// A saved, not yet posted product exchange. No number, no stock, balance or cashbox effect.
const exchangeDraftSchema = new mongoose.Schema(
  {
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', default: null },
    fromProductId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    toProductId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    quantity: { type: Number, required: true, min: 0 },
    fromQuantity: { type: Number, default: null, min: 0 },
    warehouseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Warehouse', default: null },
    fromBucket: { type: String, enum: ['AVAILABLE', 'DAMAGED'], default: 'AVAILABLE' },
    exchangeRate: { type: Number, default: null },
    settlement: { type: mongoose.Schema.Types.Mixed, default: null },
    reason: { type: String, trim: true, default: '' },
    date: { type: Date, default: null },
    status: { type: String, enum: ['DRAFT', 'POSTING', 'POSTED', 'DISCARDED'], default: 'DRAFT', index: true },
    documentId: { type: mongoose.Schema.Types.ObjectId, default: null },
    postedAt: { type: Date, default: null },
    // A draft can hold several lines on each side. The single from/to fields above stay filled from the first
    // line, so anything that still reads a draft the old way keeps working.
    givenLines: {
      type: [new mongoose.Schema({
        productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
        quantity: { type: Number, required: true, min: 0 },
        unitPrice: { type: Number, default: null, min: 0 },
        stockBucket: { type: String, enum: ['AVAILABLE', 'DAMAGED'], default: 'AVAILABLE' },
      }, { _id: false })],
      default: [],
    },
    takenLines: {
      type: [new mongoose.Schema({
        productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
        quantity: { type: Number, required: true, min: 0 },
        unitPrice: { type: Number, default: null, min: 0 },
        stockBucket: { type: String, enum: ['AVAILABLE', 'DAMAGED'], default: 'AVAILABLE' },
      }, { _id: false })],
      default: [],
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('ExchangeDraft', exchangeDraftSchema);
