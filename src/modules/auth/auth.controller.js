const bcrypt = require('bcryptjs');
const User = require('../users/user');
const crypto = require('crypto');
const { sendResetEmail } = require('./mailer');
const RefreshToken = require('./refreshToken');
const { signAccessToken } = require('../../shared/config/jwt');

const { logAudit } = require('../../shared/services/audit.service');

const MAX_FAILED_ATTEMPTS = () => Math.max(1, Number(process.env.LOGIN_MAX_FAILED_ATTEMPTS || 5));

const DEFAULT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';
const REMEMBER_EXPIRES_IN = process.env.JWT_REMEMBER_EXPIRES_IN || '30d';

function signToken(user, rememberMe = false) {
    return signAccessToken(user, {
        expiresIn: rememberMe ? REMEMBER_EXPIRES_IN : DEFAULT_EXPIRES_IN,
    });
}

// POST /api/auth/signup
async function signup(req, res, next) {
    try {
        const {
            fullName,
            email,
            companyName,
            username,
            password,
            confirmPassword,
        } = req.body || {};

        if (!fullName || !email || !companyName || !username || !password) {
            return res.status(400).json({
                success: false,
                message: 'All fields (full name, email, company name, username, and password) are required.',
            });
        }

        if (confirmPassword !== undefined && password !== confirmPassword) {
            return res.status(400).json({
                success: false,
                message: 'Password and confirm password do not match.',
            });
        }

        if (String(password).length < 6) {
            return res.status(400).json({
                success: false,
                message: 'Password must be at least 6 characters long.',
            });
        }

        const normalizedEmail = String(email).trim().toLowerCase();
        const normalizedUsername = String(username).trim().toLowerCase();

        const existingUser = await User.findOne({
            $or: [{ email: normalizedEmail }, { username: normalizedUsername }],
        }).lean();

        if (existingUser) {
            const conflictField =
                existingUser.email === normalizedEmail ? 'Email' : 'Username';
            return res.status(409).json({
                success: false,
                message: `${conflictField} is already in use.`,
            });
        }

        const usersCount = await User.countDocuments();
        const assignedRole = usersCount === 0 ? 'SUPER_ADMIN' : 'SALES';
        const passwordHash = await bcrypt.hash(String(password), 10);

        const user = await User.create({
            fullName: String(fullName).trim(),
            email: normalizedEmail,
            companyName: String(companyName).trim(),
            username: normalizedUsername,
            passwordHash,
            role: assignedRole,
            isActive: true,
        });

        const token = signToken(user, false);

        return res.status(201).json({
            success: true,
            message: 'Account created successfully.',
            token,
            user: {
                id: user._id,
                fullName: user.fullName,
                email: user.email,
                companyName: user.companyName,
                username: user.username,
                role: user.role,
                permissions: user.permissions,
                isActive: user.isActive,
            },
        });
    } catch (err) {
        if (err && err.code === 11000) {
            const key = Object.keys(err.keyPattern || {})[0];
            const label = key === 'email' ? 'Email' : 'Username';
            return res.status(409).json({
                success: false,
                message: `${label} is already in use.`,
            });
        }
        if (next) return next(err);
        return res.status(500).json({
            success: false,
            message: 'Failed to create account.',
        });
    }
}

// POST /api/auth/login
async function login(req, res, next) {
    try {
        const { username, password, rememberMe = false } = req.body || {};

        if (!username || !password) {
            return res.status(400).json({
                success: false,
                message: 'Username and password are required.',
            });
        }

        const identifier = String(username).trim().toLowerCase();

        const user = await User.findOne({
            $or: [{ username: identifier }, { email: identifier }],
        }).select('+passwordHash');

        if (!user || !user.passwordHash) {
            return res.status(401).json({
                success: false,
                message: 'Invalid username or password.',
            });
        }

        if (!user.isActive) {
            return res.status(403).json({
                success: false,
                message: 'Account is inactive. Please contact your administrator.',
            });
        }

        if (user.lockedAt) {
            return res.status(423).json({
                success: false,
                code: 'ACCOUNT_LOCKED',
                message: 'Account is locked after too many failed sign-in attempts. Please contact your administrator.',
            });
        }

        const isMatch = await bcrypt.compare(String(password), user.passwordHash);
        if (!isMatch) {
            const updated = await User.findByIdAndUpdate(user._id, { $inc: { failedLoginAttempts: 1 } }, { new: true });
            if (updated && updated.failedLoginAttempts >= MAX_FAILED_ATTEMPTS() && !updated.lockedAt) {
                await User.updateOne({ _id: user._id, lockedAt: null }, { $set: { lockedAt: new Date() } });
                await logAudit({
                    entityType: 'User', entityId: user._id, entityNumber: user.username, action: 'UPDATE',
                    reason: 'Account locked after failed sign-in attempts',
                    after: { failedLoginAttempts: updated.failedLoginAttempts, locked: true }, performedBy: user._id,
                });
            }
            return res.status(401).json({
                success: false,
                message: 'Invalid username or password.',
            });
        }

        user.lastLoginAt = new Date();
        user.failedLoginAttempts = 0;
        await user.save();

        const token = signToken(user, Boolean(rememberMe));

        return res.status(200).json({
            success: true,
            message: 'Signed in successfully.',
            token,
            user: {
                id: user._id,
                fullName: user.fullName,
                email: user.email,
                companyName: user.companyName,
                username: user.username,
                role: user.role,
                permissions: user.permissions,
                isActive: user.isActive,
                lastLoginAt: user.lastLoginAt,
                mustChangePassword: !!user.mustChangePassword,
            },
        });
    } catch (err) {
        if (next) return next(err);
        return res.status(500).json({
            success: false,
            message: 'Failed to sign in.',
        });
    }
}

// POST /api/auth/change-password  { currentPassword, newPassword }
// Also the only way out of a temporary password. Returns a fresh token; older tokens stop working.
async function changePassword(req, res, next) {
    try {
        const { currentPassword, newPassword, confirmPassword } = req.body || {};
        if (!currentPassword || !newPassword) {
            return res.status(400).json({ success: false, message: 'Current password and new password are required.' });
        }
        if (confirmPassword !== undefined && newPassword !== confirmPassword) {
            return res.status(400).json({ success: false, message: 'Password and confirm password do not match.' });
        }
        if (String(newPassword).length < 6) {
            return res.status(400).json({ success: false, message: 'Password must be at least 6 characters long.' });
        }
        const user = await User.findById(req.user._id).select('+passwordHash');
        if (!user || !(await bcrypt.compare(String(currentPassword), user.passwordHash))) {
            return res.status(400).json({ success: false, message: 'Current password is incorrect.' });
        }
        if (String(currentPassword) === String(newPassword)) {
            return res.status(400).json({ success: false, message: 'The new password must be different from the current one.' });
        }
        user.passwordHash = await bcrypt.hash(String(newPassword), 10);
        user.mustChangePassword = false;
        user.tokenVersion = Number(user.tokenVersion || 0) + 1;
        await user.save();
        await RefreshToken.updateMany({ userId: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
        await logAudit({
            entityType: 'User', entityId: user._id, entityNumber: user.username, action: 'UPDATE',
            reason: 'Password changed by the user', after: { passwordUpdatedAt: new Date() }, performedBy: user._id,
        });
        return res.status(200).json({ success: true, message: 'Password changed.', token: signToken(user, false) });
    } catch (err) {
        if (next) return next(err);
        return res.status(500).json({ success: false, message: 'Failed to change password.' });
    }
}

// GET /api/auth/me
async function me(req, res) {
    return res.status(200).json({
        success: true,
        user: req.user,
    });
}

function hashResetToken(token) {
        return crypto.createHash('sha256').update(String(token)).digest('hex');
    }

    // POST /api/auth/forgot-password
    async function forgotPassword(req, res, next) {
        try {
            const { email } = req.body || {};

            if (!email) {
                return res.status(400).json({
                    success: false,
                    message: 'Email is required.',
                });
            }

            const normalizedEmail = String(email).trim().toLowerCase();
            const user = await User.findOne({ email: normalizedEmail });

            if (user && user.isActive) {
                const rawToken = crypto.randomBytes(32).toString('hex');
                user.resetPasswordTokenHash = hashResetToken(rawToken);
                user.resetPasswordExpiresAt = new Date(Date.now() + 15 * 60 * 1000);
                await user.save();

                const baseUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
                const resetLink = `${baseUrl}/reset-password?token=${rawToken}`;

               
                  try {
                          await sendResetEmail(user.email, resetLink);
                     } catch (mailErr) {
                     console.error('Failed to send reset email:', mailErr.message);
                     }
            }

            // نفس الرد دايمًا عشان محدش يعرف الإيميل مسجل ولا لأ
            return res.status(200).json({
                success: true,
                message: 'If an account with that email exists, a reset link has been sent.',
            });
        } catch (err) {
            if (next) return next(err);
            return res.status(500).json({
                success: false,
                message: 'Failed to process request.',
            });
        }
    }

    // POST /api/auth/reset-password
    async function resetPassword(req, res, next) {
        try {
            const { token, password, confirmPassword } = req.body || {};

            if (!token || !password) {
                return res.status(400).json({
                    success: false,
                    message: 'Token and new password are required.',
                });
            }

            if (confirmPassword !== undefined && password !== confirmPassword) {
                return res.status(400).json({
                    success: false,
                    message: 'Password and confirm password do not match.',
                });
            }

            if (String(password).length < 6) {
                return res.status(400).json({
                    success: false,
                    message: 'Password must be at least 6 characters long.',
                });
            }

            const user = await User.findOne({
                resetPasswordTokenHash: hashResetToken(token),
                resetPasswordExpiresAt: { $gt: new Date() },
            }).select('+resetPasswordTokenHash +resetPasswordExpiresAt +passwordHash');

            if (!user) {
                return res.status(400).json({
                    success: false,
                    message: 'Reset link is invalid or has expired.',
                });
            }

            user.passwordHash = await bcrypt.hash(String(password), 10);
            user.failedLoginAttempts = 0;
            user.lockedAt = null;
            user.mustChangePassword = false;
            user.tokenVersion = Number(user.tokenVersion || 0) + 1;
            user.resetPasswordTokenHash = null;
            user.resetPasswordExpiresAt = null;
            await user.save();

            return res.status(200).json({
                success: true,
                message: 'Password has been reset successfully.',
            });
        } catch (err) {
            if (next) return next(err);
            return res.status(500).json({
                success: false,
                message: 'Failed to reset password.',
            });
        }
    }

  module.exports = { signup, login, me, changePassword, forgotPassword, resetPassword };