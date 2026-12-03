const mongoose = require('mongoose');

const invoiceSchema = new mongoose.Schema(
  {
    number: {
      type: String,
      required: [true, 'Invoice number is required'],
      unique: true,
      trim: true,
    },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Customer',
      default: null,
    },
    // Warehouse the goods came out of / went back into. null = main warehouse.
    warehouseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Warehouse', default: null },
    customerNameSnapshot: {
      type: String,
      trim: true,
      default: 'Walk-in Customer',
    },
    type: {
      type: String,
      enum: ['CASH', 'CREDIT', 'WHOLESALE', 'MIXED'],
      required: true,
      default: 'CASH',
    },
    date: {
      type: Date,
      required: true,
      default: Date.now,
    },
    // When the customer should pay (optional). Used for "overdue N days".
    dueDate: {
      type: Date,
      default: null,
    },
    // Independent totals per currency (no auto-conversion between USD and Kz)
    totals: {
      usd: { type: Number, default: 0, min: 0 },
      kz: { type: Number, default: 0, min: 0 },
    },
    paidAmount: {
      usd: { type: Number, default: 0, min: 0 },
      kz: { type: Number, default: 0, min: 0 },
    },
    remainingAmount: {
      usd: { type: Number, default: 0, min: 0 },
      kz: { type: Number, default: 0, min: 0 },
    },
    // A cash sale where the customer handed over more than the total: what they gave, and what went back.
    // The extra is change: not a payment, not a customer credit, and nothing is converted between currencies.
    amountReceived: {
      usd: { type: Number, default: 0, min: 0 },
      kz: { type: Number, default: 0, min: 0 },
    },
    change: {
      usd: { type: Number, default: 0, min: 0 },
      kz: { type: Number, default: 0, min: 0 },
    },
    status: {
      type: String,
      enum: ['PAID', 'UNPAID', 'PARTIAL', 'CANCELLED'],
      default: 'UNPAID',
    },
    cancelReason: {
      type: String,
      trim: true,
      default: '',
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
    notes: {
      type: String,
      trim: true,
      default: '',
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  { timestamps: true }
);

invoiceSchema.index({ customerId: 1, date: -1 });
invoiceSchema.index({ status: 1, date: -1 });
invoiceSchema.index({ date: -1 });

module.exports = mongoose.model('Invoice', invoiceSchema);