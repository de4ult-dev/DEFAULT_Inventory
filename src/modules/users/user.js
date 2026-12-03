const mongoose = require('mongoose');

const userSchema = new mongoose.Schema(
    {
        fullName: {
            type: String,
            required: [true, 'Full name is required'],
            trim: true,
        },
        email: {
            type: String,
            required: [true, 'Email is required'],
            unique: true,
            trim: true,
            lowercase: true,
        },
        // The phone printed on the user form. Optional.
        phone: { type: String, trim: true, default: '' },
        companyName: {
            type: String,
            required: [true, 'Company name is required'],
            trim: true,
        },
        username: {
            type: String,
            required: [true, 'Username is required'],
            unique: true,
            trim: true,
            lowercase: true,
        },
        passwordHash: {
            type: String,
            required: [true, 'Password hash is required'],
            select: false,
        },
        role: {
            type: String,
            enum: ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'SALES', 'WAREHOUSE', 'VIEWER', 'CONTROLLER'],
            required: true,
            default: 'SALES',
        },
        permissions: {
            type: [String],
            default: [],
        },
        // Per-user overrides of the role defaults: { module: 'NONE'|'VIEW'|'EDIT'|'FULL' } (see shared/permissions.js)
        modulePermissions: { type: mongoose.Schema.Types.Mixed, default: {} },
        // Warehouses this user may not use or see (API answers 403, lists hide them). Empty = no restriction.
        blockedWarehouseIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
        // What the AI assistant may do for this user, acting as the user and never above them.
        // NONE = no AI at all (default), READ = answers from data the user may see, ACTIONS = may also propose changes (each needs the user's confirmation). Set by SUPER_ADMIN only.
        aiAccess: { type: String, enum: ['NONE', 'READ', 'ACTIONS'], default: 'NONE' },
        isActive: {
            type: Boolean,
            default: true,
        },
        lastLoginAt: {
            type: Date,
            default: null,
        },
        // Sign-in lockout: counts wrong passwords in a row; lockedAt is set when the limit is reached.
        failedLoginAttempts: { type: Number, default: 0 },
        lockedAt: { type: Date, default: null },
        // Set when an admin gives a temporary password; every route except change-password is blocked until it is changed.
        mustChangePassword: { type: Boolean, default: false },
        // Part of every access token. Raising it signs the user out of all sessions.
        tokenVersion: { type: Number, default: 0 },
          resetPasswordTokenHash: {
        type: String,
        default: null,
        select: false,
    },
    resetPasswordExpiresAt: {
        type: Date,
        default: null,
        select: false,
    },
    },
    { timestamps: true }
);

// للحفاظ على التوافق مع أي كود قديم بيقرأ user.name
userSchema.virtual('name').get(function () {
    return this.fullName;
});

userSchema.index({ role: 1, isActive: 1 });
userSchema.index({ isActive: 1 });
userSchema.index({ lastLoginAt: 1 });

module.exports = mongoose.model('User', userSchema);