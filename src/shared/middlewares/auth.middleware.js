const { verifyAccessToken, userIdFromClaims } = require('../config/jwt');
const { denial } = require('../permissions');
const User = require('../../modules/users/user');

// Routes a user with a temporary password may still call.
const MUST_CHANGE_ALLOWED = ['/api/auth/change-password', '/api/auth/me'];

async function authMiddleware(req, res, next) {
    try {
        const authHeader = req.headers.authorization || '';
        if (!authHeader.startsWith('Bearer ')) {
            return res.status(401).json({
                success: false,
                message: 'Authentication token is missing.',
            });
        }

        const token = authHeader.slice(7).trim();
        const decoded = verifyAccessToken(token);

        const user = await User.findById(userIdFromClaims(decoded)).lean();
        if (!user || !user.isActive) {
            return res.status(401).json({
                success: false,
                message: 'User not found or inactive.',
            });
        }

        if (Number(decoded.tv || 0) !== Number(user.tokenVersion || 0)) {
            return res.status(401).json({
                success: false,
                message: 'Session ended. Please sign in again.',
            });
        }

        if (user.mustChangePassword) {
            const path = String(req.originalUrl || '').split('?')[0].replace(/\/+$/, '');
            if (!MUST_CHANGE_ALLOWED.includes(path)) {
                return res.status(403).json({
                    success: false,
                    code: 'PASSWORD_CHANGE_REQUIRED',
                    message: 'You must change your temporary password before continuing.',
                });
            }
        }

        const denied = denial(user, req);
        if (denied) {
            return res.status(403).json({ success: false, message: denied });
        }

        req.user = user;
        return next();
    } catch {
        return res.status(401).json({
            success: false,
            message: 'Invalid or expired token.',
        });
    }
}

function authorizeRoles(...allowedRoles) {
    return (req, res, next) => {
        if (!req.user || !allowedRoles.includes(req.user.role)) {
            return res.status(403).json({
                success: false,
                message: 'You do not have permission to perform this action.',
            });
        }
        return next();
    };
}

module.exports = { authMiddleware, authorizeRoles };