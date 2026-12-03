const mongoose = require('mongoose');

const exchangeSideSchema = new mongoose.Schema(
    {
        productId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Product',
            required: true,
        },
        skuSnapshot: { type: String, trim: true, default: '' },
        nameSnapshot: { type: String, trim: true, default: '' },
        stockBucket: {
            type: String,
            enum: ['AVAILABLE', 'DAMAGED'],
            default: 'AVAILABLE',
        },
        quantity: { type: Number, required: true, min: 0 },
        unitCost: { type: Number, required: true, min: 0 },
        // The price the line is valued at, as the exchange frame shows it. null on documents made before it existed,
        // which keep their cost-based value.
        unitPrice: { type: Number, default: null, min: 0 },
        currency: { type: String, enum: ['USD', 'Kz'], required: true },
        totalValue: { type: Number, required: true, min: 0 },
    },
    { _id: false }
);

const productExchangeSchema = new mongoose.Schema(
    {
        number: {
            type: String,
            required: [true, 'Exchange number is required'],
            unique: true,
            trim: true,
        },
        status: {
            type: String,
            enum: ['PENDING', 'POSTED', 'CANCELLED'],
            default: 'POSTED',
        },
        // Warehouse both sides of the exchange use. null = main warehouse.
        warehouseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Warehouse', default: null },
        customerId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Customer',
            default: null,
        },
        customerNameSnapshot: {
            type: String,
            trim: true,
            default: '',
        },
        // One exchange can take back several products and give several in return. Documents made before lines
        // existed carry a single outgoing and incoming side; they stay readable and are migrated by
        // scripts/migrate-exchange-lines.js.
        outgoing: {
            type: exchangeSideSchema,
            required: false,
        },
        incoming: {
            type: exchangeSideSchema,
            required: false,
        },
        outgoingLines: { type: [exchangeSideSchema], default: [] },
        incomingLines: { type: [exchangeSideSchema], default: [] },
        exchangeRate: {
            type: Number,
            default: 1,
            min: 0,
        },
        // Price difference agreed with the customer (see exchanges.settlement.js). Takes effect on completion.
        settlement: { type: mongoose.Schema.Types.Mixed, default: null },
        reason: {
            type: String,
            trim: true,
            default: '',
        },
        completedAt: { type: Date, default: null },
        cancelledAt: { type: Date, default: null },
        cancelReason: { type: String, trim: true, default: '' },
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

productExchangeSchema.index({ date: -1 });
productExchangeSchema.index({ status: 1, date: -1 });
productExchangeSchema.index({ customerId: 1, date: -1 });

module.exports = mongoose.model('ProductExchange', productExchangeSchema);