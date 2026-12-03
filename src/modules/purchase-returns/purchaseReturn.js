const mongoose = require('mongoose');

// Temporary number prefix. The real numbering format is Ahmed's decision (held): change it here only.
const PURCHASE_RETURN_PREFIX = 'PR';

const purchaseReturnItemSchema = new mongoose.Schema(
    {
        productId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Product',
            required: true,
        },
        skuSnapshot: { type: String, trim: true, default: '' },
        nameSnapshot: { type: String, trim: true, default: '' },
        quantity: { type: Number, required: true, min: 0 },
        // Cost the goods leave stock at, in the product's own currency (what they were received at).
        unitCost: { type: Number, required: true, min: 0 },
        currency: { type: String, enum: ['USD', 'Kz'], required: true },
        // The supplier price from the source document, in the document currency (what the payable goes down by).
        payableUnitCost: { type: Number, required: true, min: 0 },
        lineTotal: { type: Number, required: true, min: 0 },
        sourceQuantity: { type: Number, default: 0, min: 0 },
    },
    { _id: false }
);

const purchaseReturnSchema = new mongoose.Schema(
    {
        number: {
            type: String,
            required: [true, 'Purchase return number is required'],
            unique: true,
            trim: true,
        },
        supplierId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Supplier',
            required: true,
            index: true,
        },
        supplierNameSnapshot: { type: String, trim: true, default: '' },
        // What the goods came from: a received container (CNT-...) or a local purchase (LP-...).
        sourceType: {
            type: String,
            enum: ['CONTAINER_RECEIPT', 'LOCAL_PURCHASE'],
            required: true,
        },
        sourceId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'PurchaseOrder',
            required: true,
            index: true,
        },
        sourceNumber: { type: String, trim: true, default: '' },
        // Warehouse the goods go back out of. null = main warehouse.
        warehouseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Warehouse', default: null },
        // Same currency as the source document. Never converted.
        currency: { type: String, enum: ['USD', 'Kz'], required: true },
        items: { type: [purchaseReturnItemSchema], default: [] },
        totalAmount: { type: Number, required: true, default: 0, min: 0 },
        // Exactly what was taken off the supplier, so a cancel can put it back the same way.
        supplierEffect: {
            currency: { type: String, enum: ['USD', 'Kz'], default: 'Kz' },
            payableReduction: { type: Number, default: 0 },
            creditCreated: { type: Number, default: 0 },
        },
        status: {
            type: String,
            enum: ['POSTED', 'CANCELLED'],
            default: 'POSTED',
            required: true,
        },
        reason: { type: String, trim: true, default: '' },
        date: { type: Date, required: true, default: Date.now },
        cancelReason: { type: String, trim: true, default: '' },
        cancelledAt: { type: Date, default: null },
        cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    },
    { timestamps: true }
);

purchaseReturnSchema.index({ supplierId: 1, date: -1 });
purchaseReturnSchema.index({ date: -1 });

module.exports = mongoose.model('PurchaseReturn', purchaseReturnSchema);
module.exports.PURCHASE_RETURN_PREFIX = PURCHASE_RETURN_PREFIX;
