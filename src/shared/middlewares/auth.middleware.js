const { verifyAccessToken, userIdFromClaims } = require('../config/jwt');
const User = require('../../modules/users/user');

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