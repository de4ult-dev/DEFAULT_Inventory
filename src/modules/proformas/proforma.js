const mongoose = require('mongoose');

const proformaItemSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    skuSnapshot: { type: String, trim: true, required: true },
    nameSnapshot: { type: String, trim: true, required: true },
    quantity: { type: Number, required: true, min: 0 },
    unitPrice: { type: Number, required: true, min: 0 },
    currency: { type: String, enum: ['USD', 'Kz'], required: true },
    lineTotal: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

// A quote. It never touches stock, cashboxes or customer balances.
// Converting it creates a normal invoice (and only then does stock move).
const proformaSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true, trim: true },
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', default: null },
    customerNameSnapshot: { type: String, trim: true, default: 'Walk-in Customer' },
    priceList: { type: String, trim: true, default: 'CASH' },
    date: { type: Date, required: true, default: Date.now },
    validUntil: { type: Date, default: null },
    items: { type: [proformaItemSchema], default: [] },
    totals: {
      usd: { type: Number, default: 0, min: 0 },
      kz: { type: Number, default: 0, min: 0 },
    },
    // DRAFT -> CONVERTING (short, while the invoice is being made) -> CONVERTED, or CANCELLED
    status: { type: String, enum: ['DRAFT', 'CONVERTING', 'CONVERTED', 'CANCELLED'], default: 'DRAFT' },
    invoiceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Invoice', default: null },
    invoiceNumber: { type: String, trim: true, default: '' },
    notes: { type: String, trim: true, default: '' },
    cancelReason: { type: String, trim: true, default: '' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

proformaSchema.index({ status: 1, date: -1 });
proformaSchema.index({ customerId: 1, date: -1 });

module.exports = mongoose.model('Proforma', proformaSchema);
