const mongoose = require('mongoose');

// Money paid to a supplier out of a cashbox. The cashbox's currency is what leaves it; when the debt is in
// the other currency the payment also carries the rate it settled at (Kz per USD), never a summed balance.
const supplierPaymentSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true, trim: true },
    status: { type: String, enum: ['POSTED', 'CANCELLED'], default: 'POSTED' },
    supplierId: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', required: true, index: true },
    supplierNameSnapshot: { type: String, trim: true, default: '' },
    cashboxId: { type: mongoose.Schema.Types.ObjectId, ref: 'Cashbox', required: true },
    cashboxNameSnapshot: { type: String, trim: true, default: '' },
    currency: { type: String, enum: ['USD', 'Kz'], required: true },
    amount: { type: Number, required: true, min: 0 },
    // The debt this payment settles. Same as currency unless the payment was made in the other currency
    // at a rate: then amount is what left the cashbox and settledAmount is what came off what we owe.
    settleCurrency: { type: String, enum: ['USD', 'Kz'], default: null },
    settledAmount: { type: Number, default: null, min: 0 },
    // Kz per USD, the rate the user typed on the form. Null on a same-currency payment.
    rate: { type: Number, default: null, min: 0 },
    // The container order the payment is applied to, when the user picked one.
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'PurchaseOrder', default: null },
    reference: { type: String, trim: true, default: '' },
    date: { type: Date, required: true, default: Date.now },
    // Part of the payment that was more than owed; it sits as an advance (credit) with the supplier, same currency.
    creditAmount: { type: Number, default: 0, min: 0 },
    notes: { type: String, trim: true, default: '' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    cancelledAt: { type: Date, default: null },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    cancelReason: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

supplierPaymentSchema.index({ date: -1 });
supplierPaymentSchema.index({ status: 1, date: -1 });

module.exports = mongoose.model('SupplierPayment', supplierPaymentSchema);
