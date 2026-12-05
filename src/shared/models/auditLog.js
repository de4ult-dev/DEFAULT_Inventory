const mongoose = require('mongoose');

const auditLogSchema = new mongoose.Schema(
  {
    entityType: {
      type: String,
      required: [true, 'Entity type is required'],
      trim: true,
    },
    entityId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    entityNumber: {
      type: String,
      trim: true,
      default: '',
    },
    action: {
      type: String,
      enum: [
        'CREATE',
        'UPDATE',
        'DELETE',
        'POST',
        'RECEIVE',
        'CANCEL',
        'REVERSE',
        'OVERRIDE',
        'TRANSFER',
        'APPLY_CREDIT',
        'CREDIT_ADD',
        'CREDIT_DEDUCT',
        'REPLACE_DAMAGED',
        'AI_CALL',
      ],
      required: true,
    },
    reason: {
      type: String,
      trim: true,
      default: '',
    },
    // The same reason in a form a client can present in another language: a stable key such as
    // "Proforma:CREATE", the Arabic sentence, and the parts the sentence was built from. Older rows have
    // none of these and are read from `reason` alone.
    reasonKey: {
      type: String,
      trim: true,
      default: '',
    },
    reasonAr: {
      type: String,
      trim: true,
      default: '',
    },
    reasonParams: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    before: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    after: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    performedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    // Who/what the entry is about and how much money it moved, taken from the document when it is written.
    // Filled by logAudit; older rows have none and the audit page derives what it can from `after`.
    party: {
      type: String,
      trim: true,
      default: '',
    },
    amount: {
      type: Number,
      default: null,
    },
    currency: {
      type: String,
      trim: true,
      default: null,
    },
    timestamp: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: true }
);

auditLogSchema.index({ entityType: 1, entityId: 1, timestamp: -1 });
auditLogSchema.index({ performedBy: 1, timestamp: -1 });
auditLogSchema.index({ timestamp: -1 });
auditLogSchema.index({ party: 1 });

module.exports = mongoose.model('AuditLog', auditLogSchema);