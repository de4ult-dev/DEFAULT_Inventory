const mongoose = require('mongoose');

// A purchase return saved as a draft: no number, no stock effect, no supplier effect.
// It gets its number and its effects only when posted, through the normal create service.
const purchaseReturnDraftSchema = new mongoose.Schema(
    {
        sourceType: {
            type: String,
            enum: ['CONTAINER_RECEIPT', 'LOCAL_PURCHASE'],
            required: true,
        },
        sourceId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'PurchaseOrder',
            required: true,
        },
        supplierId: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', default: null },
        warehouseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Warehouse', default: null },
        items: {
            type: [
                {
                    _id: false,
                    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
                    quantity: { type: Number, required: true, min: 0 },
                },
            ],
            default: [],
        },
        reason: { type: String, trim: true, default: '' },
        date: { type: Date, default: null },
        status: {
            type: String,
            enum: ['DRAFT', 'POSTING', 'POSTED', 'DISCARDED'],
            default: 'DRAFT',
            required: true,
        },
        documentId: { type: mongoose.Schema.Types.ObjectId, ref: 'PurchaseReturn', default: null },
        postedAt: { type: Date, default: null },
        createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    },
    { timestamps: true }
);

purchaseReturnDraftSchema.index({ status: 1, updatedAt: -1 });

module.exports = mongoose.model('PurchaseReturnDraft', purchaseReturnDraftSchema);
