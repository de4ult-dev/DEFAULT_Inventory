// Single place for JWT config, signing and verification.
// There are NO default secrets: if a secret is missing the app refuses to start.
const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const KNOWN_PLACEHOLDERS = new Set([
    'change_this_secret_in_env',
    'change_me_access_secret',
    'change_me_refresh_secret',
]);
const MIN_SECRET_LENGTH_PRODUCTION = 32;

function readSecret(name) {
    const value = process.env[name];
    if (!value || !String(value).trim()) {
        throw new Error(`Missing required environment variable ${name}. Set it in .env (see README) before starting the server.`);
    }
    if (KNOWN_PLACEHOLDERS.has(value)) {
        throw new Error(`${name} is set to a known placeholder value. Use a long random secret.`);
    }
    if (process.env.NODE_ENV === 'production' && value.length < MIN_SECRET_LENGTH_PRODUCTION) {
        throw new Error(`${name} must be at least ${MIN_SECRET_LENGTH_PRODUCTION} characters in production.`);
    }
    return value;
}

// Called at startup (server.js). Throws if anything is missing or unsafe.
function assertJwtConfig() {
    const access = readSecret('JWT_SECRET');
    const refresh = readSecret('JWT_REFRESH_SECRET');
    if (access === refresh) {
        throw new Error('JWT_SECRET and JWT_REFRESH_SECRET must be different values.');
    }
}

const accessSecret = () => readSecret('JWT_SECRET');
const refreshSecret = () => readSecret('JWT_REFRESH_SECRET');

// Access token. Carries both `id` and `sub` (same value) so every consumer works.
// `extraClaims` is for additional payload fields only; it cannot override id/sub.
function signAccessToken(user, { expiresIn, extraClaims = {} } = {}) {
    const id = String(user._id || user.id);
    return jwt.sign(
        { ...extraClaims, id, sub: id, username: user.username, role: user.role, tv: Number(user.tokenVersion || 0) },
        accessSecret(),
        { expiresIn: expiresIn || process.env.JWT_ACCESS_TTL || '15m' }
    );
}

function verifyAccessToken(token) {
    return jwt.verify(token, accessSecret());
}

function userIdFromClaims(decoded) {
    return decoded && (decoded.id || decoded.sub);
}

function signRefreshToken(user) {
    const days = Number(process.env.JWT_REFRESH_DAYS || 7);
    return jwt.sign(
        { sub: String(user._id || user.id), jti: crypto.randomUUID() },
        refreshSecret(),
        { expiresIn: `${days}d` }
    );
}

function verifyRefreshToken(token) {
    return jwt.verify(token, refreshSecret());
}

module.exports = {
    assertJwtConfig,
    signAccessToken,
    verifyAccessToken,
    userIdFromClaims,
    signRefreshToken,
    verifyRefreshToken,
};
