const mongoose = require('mongoose');

// A fixed document that records what a customer, supplier or cashbox already owed or held
// when the system started. One currency per document, never converted.
//   CUSTOMER: DEBIT = the customer owes us, CREDIT = we hold their advance.
//   SUPPLIER: PAYABLE = we owe the supplier.
//   CASHBOX : IN = money already in the cashbox.
const openingBalanceSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true, trim: true },
    kind: { type: String, enum: ['CUSTOMER', 'SUPPLIER', 'CASHBOX'], required: true },
    partyId: { type: mongoose.Schema.Types.ObjectId, required: true },
    partyName: { type: String, trim: true, default: '' },
    currency: { type: String, enum: ['USD', 'Kz'], required: true },
    direction: { type: String, enum: ['DEBIT', 'CREDIT', 'PAYABLE', 'IN'], required: true },
    amount: { type: Number, required: true, min: 0.01 },
    date: { type: Date, required: true },
    notes: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['POSTED', 'CANCELLED'], default: 'POSTED' },
    cancelReason: { type: String, trim: true, default: '' },
    cancelledAt: { type: Date, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

openingBalanceSchema.index({ kind: 1, partyId: 1, currency: 1, status: 1 });
openingBalanceSchema.index({ date: -1 });

module.exports = mongoose.model('OpeningBalance', openingBalanceSchema);
