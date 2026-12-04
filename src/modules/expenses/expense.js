const mongoose = require('mongoose');

const expenseSchema = new mongoose.Schema(
  {
    number: {
      type: String,
      required: [true, 'Expense number is required'],
      unique: true,
      trim: true,
    },
    category: {
      type: String,
      // validated against ExpenseCategory (manageable list)
      trim: true,
      uppercase: true,
      required: [true, 'Expense category is required'],
      default: 'OTHER',
    },
    status: {
      type: String,
      // PENDING = waiting for a manager (no money moved yet); REJECTED = a manager said no (closed, nothing moved).
      enum: ['PENDING', 'POSTED', 'CANCELLED', 'REJECTED'],
      default: 'POSTED',
    },
    amount: {
      type: Number,
      required: [true, 'Expense amount is required'],
      min: 0.01,
    },
    currency: {
      type: String,
      enum: ['USD', 'Kz'],
      required: [true, 'Expense currency is required'],
      default: 'Kz',
    },
    cashboxId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Cashbox',
      required: [true, 'Cashbox is required'],
    },
    cashboxNameSnapshot: {
      type: String,
      trim: true,
      default: '',
    },
    paidAmount: {
      type: Number,
      required: true,
      min: 0,
    },
    paidCurrency: {
      type: String,
      enum: ['USD', 'Kz'],
      required: true,
    },
    exchangeRate: {
      type: Number,
      default: 1,
      min: 0,
    },
    isLumpSum: {
      type: Boolean,
      default: true,
    },
    // Lump sum: one total for a period (e.g. "December rent"), no line items
    periodFrom: { type: Date, default: null },
    periodTo: { type: Date, default: null },
    // Zakat expenses carry how they were worked out: the method, the rate in force, the base it was
    // applied to and the amount that went in. Null on every other expense.
    zakat: {
      type: {
        method: { type: String, enum: ['PERCENT', 'FIXED'] },
        ratePercent: { type: Number, default: null },
        baseAmount: { type: Number, default: null },
        amount: { type: Number, default: null },
      },
      default: null,
    },
    receipt: {
      type: {
        filename: String,
        storedName: String,
        mimeType: String,
        size: Number,
        uploadedAt: Date,
        uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      },
      default: null,
    },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    approvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    description: {
      type: String,
      trim: true,
      default: '',
    },
    cancelReason: {
      type: String,
      trim: true,
      default: '',
    },
    rejectReason: { type: String, trim: true, default: '' },
    rejectedAt: { type: Date, default: null },
    rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    cancelledAt: {
      type: Date,
      default: null,
    },
    cancelledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    date: {
      type: Date,
      required: true,
      default: Date.now,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  { timestamps: true }
);

expenseSchema.index({ category: 1, date: -1 });
expenseSchema.index({ cashboxId: 1, date: -1 });
expenseSchema.index({ status: 1, date: -1 });

module.exports = mongoose.model('Expense', expenseSchema);