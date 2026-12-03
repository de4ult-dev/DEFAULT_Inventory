const mongoose = require('mongoose');

const productSchema = new mongoose.Schema(
    {
        embedding: { type: [Number], select: false, default: undefined },
        sku: {
            type: String,
            required: [true, 'SKU is required'],
            unique: true,
            trim: true,
            uppercase: true,
        },
        name: {
            type: String,
            required: [true, 'Product name is required'],
            trim: true,
        },
        // Optional Arabic name, searched together with name.
        nameAr: { type: String, trim: true, default: '' },
        // The barcode printed on the box (EAN/UPC or the supplier's own code). Optional, but a scan has to land on one
        // product, so two products may not carry the same code.
        barcode: { type: String, trim: true, default: '' },
        // Product image: kept on the server disk, served only through GET /api/products/:id/image.
        image: {
            filename: { type: String, default: '' },
            storedName: { type: String, default: '' },
            mimeType: { type: String, default: '' },
            size: { type: Number, default: 0 },
            uploadedAt: { type: Date, default: null },
            uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        },
        category: {
            type: String,
            trim: true,
            default: 'General',
        },
        // The unit the product is counted in (piece, box, kg...), as typed on the product form.
        unit: { type: String, trim: true, default: '' },
        // The product's own minimum, used for its Low badge. Null means the global minimum from settings applies.
        minStock: { type: Number, default: null, min: 0 },
        // The form's Description box.
        notes: { type: String, trim: true, default: '' },
        currency: {
            type: String,
            enum: ['USD', 'Kz'],
            required: [true, 'Product currency is required'],
            default: 'Kz',
        },
        prices: {
            cash: { type: Number, required: true, default: 0, min: 0 },
            credit: { type: Number, required: true, default: 0, min: 0 },
            wholesale: { type: Number, required: true, default: 0, min: 0 },
        },
        // Moving weighted average unit cost (in product currency; 0 until stock is received)
        cost: {
            type: Number,
            default: 0,
            min: 0,
        },
        stock: {
            available: {
                type: Number,
                default: 0,
                min: [0, 'Available stock cannot be negative'],
            },
            damaged: {
                type: Number,
                default: 0,
                min: [0, 'Damaged stock cannot be negative'],
            },
        },
        isActive: {
            type: Boolean,
            default: true,
        },
    },
    { timestamps: true }
);

productSchema.index({ name: 1 });
// Empty barcodes stay out of the index, so a product without one is never a duplicate of another.
productSchema.index({ barcode: 1 }, { unique: true, partialFilterExpression: { barcode: { $gt: '' } } });
productSchema.index({ category: 1 });
productSchema.index({ currency: 1, isActive: 1 });
productSchema.index({ isActive: 1 });
const { embedPassage } = require('../../shared/services/embedding.service');

productSchema.pre('save', async function () {
    if (!this.isNew && !this.isModified('name')) return;
    const vec = await embedPassage(this.name);
    this.embedding = vec || undefined;
});

productSchema.pre(['findOneAndUpdate', 'updateOne'], async function () {
    const u = this.getUpdate() || {};
    const name = (u.$set && u.$set.name) || u.name;
    if (!name) return;
    const vec = await embedPassage(name);
    if (vec) this.set({ embedding: vec });
});
module.exports = mongoose.model('Product', productSchema);