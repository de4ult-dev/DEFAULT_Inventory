const mongoose = require('mongoose');

// A place where stock is kept. One warehouse is the default ("Main Warehouse"): all stock that existed before
// warehouses, and every document that does not name a warehouse, belongs to it. Never deleted, only switched off.
const warehouseSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, unique: true, trim: true },
    location: { type: String, trim: true, default: '' },
    notes: { type: String, trim: true, default: '' },
    isDefault: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Warehouse', warehouseSchema);
