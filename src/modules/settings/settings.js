const mongoose = require('mongoose');

// One document only (key = 'main'): company details and a few app-wide options.
const settingsSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'main', unique: true },
    company: {
      name: { type: String, trim: true, default: '' },
      legalName: { type: String, trim: true, default: '' },
      phone: { type: String, trim: true, default: '' },
      email: { type: String, trim: true, lowercase: true, default: '' },
      address: { type: String, trim: true, default: '' },
      city: { type: String, trim: true, default: '' },
      country: { type: String, trim: true, default: '' },
      taxId: { type: String, trim: true, default: '' },
      logoUrl: { type: String, trim: true, default: '' },
    },
    invoiceFooter: { type: String, trim: true, default: '' },
    // Products at or below this many units show as low stock.
    lowStockThreshold: { type: Number, default: 5, min: 0, max: 100000 },
    // Zakat: a percentage of profit the SUPER_ADMIN decides. It starts unset (null), so no percentage
    // is ever applied before someone configures one. An explicit 0 means "configured, no zakat".
    zakatRate: { type: Number, default: null, min: 0, max: 100 },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Settings', settingsSchema);
