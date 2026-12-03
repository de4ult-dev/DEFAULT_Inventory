const mongoose = require('mongoose');

// A saved, not yet posted return. It carries its return number from the moment it is saved, so the returns list
// can show it beside posted ones, but it has no stock, balance or cashbox effect until it is posted.
const itemSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    quantity: { type: Number, required: true, min: 0 },
    stockBucket: { type: String, enum: ['AVAILABLE', 'DAMAGED'], default: 'AVAILABLE' },
    unitPrice: { type: Number, default: null, min: 0 },
  },
  { _id: false }
);
const refundSchema = new mongoose.Schema(
  {
    cashboxId: { type: mongoose.Schema.Types.ObjectId, ref: 'Cashbox', required: true },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: null },
    notes: { type: String, default: '' },
  },
  { _id: false }
);

const returnDraftSchema = new mongoose.Schema(
  {
    // The return number this draft will keep when it is posted: one number per return, never two.
    number: { type: String, default: null, index: true },
    invoiceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Invoice', default: null },
    // null = the invoice's warehouse when it has one, else the main warehouse.
    warehouseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Warehouse', default: null },
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', default: null },
    priceList: { type: String, default: null },
    items: { type: [itemSchema], default: [] },
    refunds: { type: [refundSchema], default: [] },
    reason: { type: String, trim: true, default: '' },
    date: { type: Date, default: null },
    status: { type: String, enum: ['DRAFT', 'POSTING', 'POSTED', 'DISCARDED'], default: 'DRAFT', index: true },
    documentId: { type: mongoose.Schema.Types.ObjectId, default: null },
    postedAt: { type: Date, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('ReturnDraft', returnDraftSchema);
