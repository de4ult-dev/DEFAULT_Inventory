const mongoose = require('mongoose');

// A "worker transfer" = goods released from the main warehouse to a customer.
// PENDING: nothing happens. COMPLETED: stock is deducted through a CREDIT invoice
// for the customer (balance goes up). CANCELLED: invoice cancelled, stock and balance restored.
const workerTransferSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true, trim: true },
    status: {
      type: String,
      enum: ['PENDING', 'COMPLETED', 'CANCELLED'],
      default: 'PENDING',
    },
    fromLocation: { type: String, trim: true, default: 'Main Warehouse' },
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: true },
    customerNameSnapshot: { type: String, trim: true, default: '' },
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    skuSnapshot: { type: String, trim: true, default: '' },
    nameSnapshot: { type: String, trim: true, default: '' },
    quantity: { type: Number, required: true, min: 0.000001 },
    // optional custom price (only SUPER_ADMIN / MANAGER); otherwise the customer's price list is used
    unitPrice: { type: Number, default: null, min: 0 },
    invoiceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Invoice', default: null },
    invoiceNumber: { type: String, trim: true, default: '' },
    date: { type: Date, required: true, default: Date.now },
    notes: { type: String, trim: true, default: '' },
    completing: { type: Boolean, default: false },
    completedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    cancelReason: { type: String, trim: true, default: '' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

workerTransferSchema.index({ status: 1, date: -1 });
workerTransferSchema.index({ customerId: 1, date: -1 });

module.exports = mongoose.models.WorkerTransfer || mongoose.model('WorkerTransfer', workerTransferSchema);
