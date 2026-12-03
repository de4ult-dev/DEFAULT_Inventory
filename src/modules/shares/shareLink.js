const mongoose = require('mongoose');

// A link anyone can open (no login) to see ONE document as a PDF, made for sending on WhatsApp.
// Only a hash of the secret is stored. It expires and can be revoked. What it shows is read again on every open,
// with the permissions of the person who made the link (if that person is switched off, the link stops working).
const shareLinkSchema = new mongoose.Schema(
  {
    tokenHash: { type: String, required: true, unique: true },
    docType: { type: String, required: true },
    docId: { type: mongoose.Schema.Types.ObjectId, required: true },
    docNumber: { type: String, default: '' },
    lang: { type: String, enum: ['ar', 'en'], default: 'en' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    revokedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    openCount: { type: Number, default: 0 },
    lastOpenedAt: { type: Date, default: null },
  },
  { timestamps: true }
);
shareLinkSchema.index({ docType: 1, docId: 1, createdAt: -1 });

module.exports = mongoose.model('ShareLink', shareLinkSchema);
