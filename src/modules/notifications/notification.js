const mongoose = require('mongoose');

// In-app notification for one user. Created by the system, read and marked read by that user only.
const TYPES = [
  'TRANSFER_INCOMING', // a warehouse transfer is on its way
  'TRANSFER_DIFFERENCE', // a transfer was received short: difference under review
  'LOW_STOCK',
  'CREDIT_LIMIT_REACHED',
  'COLLECTION_OVERDUE',
  'EXPENSE_PENDING', // an expense is waiting for a manager's approval
];

const notificationSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    type: { type: String, enum: TYPES, required: true },
    title: { type: String, trim: true, required: true },
    entityType: { type: String, trim: true, default: '' },
    entityId: { type: mongoose.Schema.Types.ObjectId, default: null },
    // Same key for the same user = one notification (so a refresh never repeats itself).
    dedupeKey: { type: String, default: null },
    readAt: { type: Date, default: null },
  },
  { timestamps: true }
);
notificationSchema.index({ userId: 1, readAt: 1, createdAt: -1 });
notificationSchema.index({ userId: 1, dedupeKey: 1 }, { unique: true, partialFilterExpression: { dedupeKey: { $type: 'string' } } });

module.exports = mongoose.model('Notification', notificationSchema);
module.exports.TYPES = TYPES;
