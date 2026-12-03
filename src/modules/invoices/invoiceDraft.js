const mongoose = require('mongoose');

// A saved, not yet posted sales invoice. No number, no stock, balance or cashbox effect.
const itemSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    quantity: { type: Number, required: true, min: 0 },
    // Only set when the person who saved it was allowed to override prices.
    unitPrice: { type: Number, default: null, min: 0 },
  },
  { _id: false }
);

const invoiceDraftSchema = new mongoose.Schema(
  {
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', default: null },
    warehouseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Warehouse', default: null },
    type: { type: String, enum: ['CASH', 'CREDIT', 'WHOLESALE', 'MIXED'], default: 'CASH' },
    priceList: { type: String, default: null },
    items: { type: [itemSchema], default: [] },
    notes: { type: String, trim: true, default: '' },
    date: { type: Date, default: null },
    dueDate: { type: Date, default: null },
    status: { type: String, enum: ['DRAFT', 'POSTING', 'POSTED', 'DISCARDED'], default: 'DRAFT', index: true },
    documentId: { type: mongoose.Schema.Types.ObjectId, default: null },
    postedAt: { type: Date, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('InvoiceDraft', invoiceDraftSchema);
