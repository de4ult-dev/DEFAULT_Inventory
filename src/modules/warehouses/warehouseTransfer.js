const mongoose = require('mongoose');

const diffSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    stockBucket: { type: String, enum: ['AVAILABLE', 'DAMAGED'], default: 'AVAILABLE' },
    quantity: { type: Number, required: true, min: 0 },
    // UNDER_REVIEW: counted in no warehouse. WRITTEN_OFF: confirmed lost. FOUND: put into the receiving warehouse after all.
    status: { type: String, enum: ['UNDER_REVIEW', 'WRITTEN_OFF', 'FOUND'], default: 'UNDER_REVIEW' },
    // Why the line arrived short, as typed on the receipt screen.
    reason: { type: String, trim: true, default: '' },
    resolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    resolvedAt: { type: Date, default: null },
    resolutionNotes: { type: String, default: '' },
  },
  { _id: false }
);

const itemSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    skuSnapshot: { type: String, default: '' },
    nameSnapshot: { type: String, default: '' },
    stockBucket: { type: String, enum: ['AVAILABLE', 'DAMAGED'], default: 'AVAILABLE' },
    quantity: { type: Number, required: true, min: 0 },
    receivedQuantity: { type: Number, default: null, min: 0 },
    unitCost: { type: Number, default: 0, min: 0 },
    currency: { type: String, enum: ['USD', 'Kz'], required: true },
  },
  { _id: false }
);

// Stock leaves the sending warehouse when the transfer is created (IN_TRANSIT) and enters the receiving one
// when it is received. Anything not received is a difference that stays UNDER_REVIEW until a manager decides.
const warehouseTransferSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true, trim: true },
    status: { type: String, enum: ['IN_TRANSIT', 'RECEIVED', 'RECEIVED_WITH_DIFFERENCES', 'CANCELLED'], default: 'IN_TRANSIT' },
    fromWarehouseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Warehouse', required: true },
    toWarehouseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Warehouse', required: true },
    items: { type: [itemSchema], default: [] },
    differences: { type: [diffSchema], default: [] },
    // Who drove the goods between the two warehouses, as shown on the receipt.
    driver: { type: String, trim: true, default: '' },
    notes: { type: String, trim: true, default: '' },
    receiveNotes: { type: String, trim: true, default: '' },
    cancelReason: { type: String, trim: true, default: '' },
    date: { type: Date, default: Date.now },
    receivedAt: { type: Date, default: null },
    receivedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    cancelledAt: { type: Date, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);
warehouseTransferSchema.index({ status: 1, date: -1 });
warehouseTransferSchema.index({ fromWarehouseId: 1, date: -1 });
warehouseTransferSchema.index({ toWarehouseId: 1, date: -1 });

module.exports = mongoose.model('WarehouseTransfer', warehouseTransferSchema);
