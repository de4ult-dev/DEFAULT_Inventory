const mongoose = require('mongoose');

// Stock held in a NON-default warehouse. The default warehouse has no rows: its stock is whatever is left of the
// product's total (Product.stock) after these rows. So the product total is always the sum of all warehouses,
// and nothing needs migrating when warehouses are introduced.
const warehouseStockSchema = new mongoose.Schema(
  {
    warehouseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Warehouse', required: true },
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    available: { type: Number, default: 0, min: [0, 'Warehouse stock cannot be negative'] },
    damaged: { type: Number, default: 0, min: [0, 'Warehouse stock cannot be negative'] },
  },
  { timestamps: true }
);
warehouseStockSchema.index({ warehouseId: 1, productId: 1 }, { unique: true });
warehouseStockSchema.index({ productId: 1 });

module.exports = mongoose.model('WarehouseStock', warehouseStockSchema);
