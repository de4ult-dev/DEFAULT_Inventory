const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
require('../helpers/test-env');
const cfg = require('../../src/shared/config/jwt');

const saved = {};
const KEYS = ['JWT_SECRET', 'JWT_REFRESH_SECRET', 'NODE_ENV'];
beforeEach(() => KEYS.forEach((k) => { saved[k] = process.env[k]; }));
afterEach(() => KEYS.forEach((k) => {
  if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
}));

const user = { _id: '507f1f77bcf86cd799439011', username: 'u', role: 'SALES' };

describe('jwt config: no default secrets', () => {
  it('assertJwtConfig passes with valid test env', () => {
    assert.doesNotThrow(() => cfg.assertJwtConfig());
  });
  it('missing JWT_SECRET fails', () => {
    delete process.env.JWT_SECRET;
    assert.throws(() => cfg.assertJwtConfig(), /JWT_SECRET/);
    assert.throws(() => cfg.signAccessToken(user), /JWT_SECRET/);
    assert.throws(() => cfg.verifyAccessToken('x.y.z'), /JWT_SECRET/);
  });
  it('empty or blank secret fails', () => {
    process.env.JWT_SECRET = '   ';
    assert.throws(() => cfg.assertJwtConfig(), /JWT_SECRET/);
  });
  it('missing JWT_REFRESH_SECRET fails', () => {
    delete process.env.JWT_REFRESH_SECRET;
    assert.throws(() => cfg.assertJwtConfig(), /JWT_REFRESH_SECRET/);
    assert.throws(() => cfg.signRefreshToken(user), /JWT_REFRESH_SECRET/);
  });
  it('old placeholder secrets are rejected', () => {
    process.env.JWT_SECRET = 'change_this_secret_in_env';
    assert.throws(() => cfg.assertJwtConfig(), /placeholder/);
  });
  it('same value for both secrets is rejected', () => {
    process.env.JWT_REFRESH_SECRET = process.env.JWT_SECRET;
    assert.throws(() => cfg.assertJwtConfig(), /different/);
  });
  it('short secret rejected in production only', () => {
    process.env.NODE_ENV = 'production';
    assert.throws(() => cfg.assertJwtConfig(), /32 characters/);
    process.env.JWT_SECRET = 'a'.repeat(40);
    process.env.JWT_REFRESH_SECRET = 'b'.repeat(40);
    assert.doesNotThrow(() => cfg.assertJwtConfig());
  });
});

describe('jwt sign and verify in one place', () => {
  it('access token carries id and sub, and verifies', () => {
    const d = cfg.verifyAccessToken(cfg.signAccessToken(user));
    assert.equal(d.id, user._id);
    assert.equal(d.sub, user._id);
    assert.equal(cfg.userIdFromClaims(d), user._id);
    assert.equal(d.role, 'SALES');
  });
  it('extra claims cannot override id or sub', () => {
    const d = cfg.verifyAccessToken(cfg.signAccessToken(user, { extraClaims: { id: 'evil', sub: 'evil', permissions: ['x'] } }));
    assert.equal(d.id, user._id);
    assert.deepEqual(d.permissions, ['x']);
  });
  it('custom expiresIn is applied', () => {
    const d = cfg.verifyAccessToken(cfg.signAccessToken(user, { expiresIn: '1h' }));
    assert.equal(d.exp - d.iat, 3600);
  });
  it('token signed with another secret is rejected', () => {
    const bad = jwt.sign({ id: user._id }, 'some_other_secret');
    assert.throws(() => cfg.verifyAccessToken(bad));
  });
  it('refresh token is not accepted as access token and vice versa', () => {
    assert.throws(() => cfg.verifyAccessToken(cfg.signRefreshToken(user)));
    assert.throws(() => cfg.verifyRefreshToken(cfg.signAccessToken(user)));
  });
  it('refresh token round-trips', () => {
    assert.equal(cfg.verifyRefreshToken(cfg.signRefreshToken(user)).sub, user._id);
  });
});
