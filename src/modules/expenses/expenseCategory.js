const mongoose = require('mongoose');

// Expense categories the user can manage. The seven original ones are created automatically (isSystem).
// A category is never deleted: when it has expenses it is only switched off, so old expenses keep their label.
const expenseCategorySchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true, trim: true, uppercase: true },
    name: { type: String, required: true, trim: true },
    // The currency this kind of expense is usually paid in (a hint for the form, not a rule)
    defaultCurrency: { type: String, enum: ['USD', 'Kz', null], default: null },
    isActive: { type: Boolean, default: true },
    isSystem: { type: Boolean, default: false },
  },
  { timestamps: true }
);

module.exports = mongoose.model('ExpenseCategory', expenseCategorySchema);
