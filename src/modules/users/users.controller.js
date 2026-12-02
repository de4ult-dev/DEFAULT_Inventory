const mongoose = require('mongoose');
const User = require('./user');
const RefreshToken = require('../auth/refreshToken');
const { hashPassword } = require('../auth/auth.service');
const { logAudit } = require('../../shared/services/audit.service');

const ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'SALES', 'WAREHOUSE', 'VIEWER'];
const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function toDto(u) {
  return {
    id: String(u._id),
    fullName: u.fullName,
    email: u.email,
    companyName: u.companyName,
    username: u.username,
    role: u.role,
    permissions: u.permissions || [],
    isActive: !!u.isActive,
    lastLoginAt: u.lastLoginAt || null,
    createdAt: u.createdAt,
  };
}
// What gets written to the audit log: never a password or hash.
const snap = (u) => ({ fullName: u.fullName, email: u.email, username: u.username, role: u.role, permissions: u.permissions || [], isActive: !!u.isActive });

function cleanPermissions(p) {
  if (!Array.isArray(p) || p.some((x) => typeof x !== 'string')) return null;
  return [...new Set(p.map((x) => x.trim()).filter(Boolean))];
}

async function otherActiveSuperAdmins(excludeId) {
  return User.countDocuments({ role: 'SUPER_ADMIN', isActive: true, _id: { $ne: excludeId } });
}

function dup(err, res) {
  if (err && err.code === 11000) {
    const key = Object.keys(err.keyPattern || {})[0];
    return fail(res, 409, `${key === 'email' ? 'Email' : 'Username'} is already in use.`);
  }
  return null;
}

// GET /api/users/roles
async function roles(req, res) {
  const counts = await User.aggregate([{ $match: { isActive: true } }, { $group: { _id: '$role', n: { $sum: 1 } } }]);
  const by = Object.fromEntries(counts.map((c) => [c._id, c.n]));
  res.json({ success: true, data: ROLES.map((r) => ({ role: r, activeUsers: by[r] || 0 })) });
}

// GET /api/users?q=&role=&active=true|false
async function list(req, res, next) {
  try {
    const { q, role, active } = req.query;
    const filter = {};
    if (role) {
      if (!ROLES.includes(String(role).toUpperCase())) return fail(res, 400, 'Invalid role.');
      filter.role = String(role).toUpperCase();
    }
    if (active === 'true') filter.isActive = true;
    if (active === 'false') filter.isActive = false;
    if (q) {
      const rx = new RegExp(esc(String(q).trim()), 'i');
      filter.$or = [{ fullName: rx }, { email: rx }, { username: rx }];
    }
    const rows = await User.find(filter).sort({ createdAt: -1 }).lean();
    res.json({ success: true, count: rows.length, data: rows.map(toDto) });
  } catch (err) { next(err); }
}

// GET /api/users/:id
async function get(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid user id.');
    const u = await User.findById(req.params.id).lean();
    if (!u) return fail(res, 404, 'User not found.');
    res.json({ success: true, data: toDto(u) });
  } catch (err) { next(err); }
}

// POST /api/users  (SUPER_ADMIN)
async function create(req, res, next) {
  try {
    const b = req.body || {};
    const fullName = String(b.fullName || '').trim();
    const email = String(b.email || '').trim().toLowerCase();
    const username = String(b.username || '').trim().toLowerCase();
    if (!fullName || !email || !username || !b.password) return fail(res, 400, 'fullName, email, username and password are required.');
    if (!/^\S+@\S+\.\S+$/.test(email)) return fail(res, 400, 'Invalid email.');
    const role = String(b.role || 'SALES').toUpperCase();
    if (!ROLES.includes(role)) return fail(res, 400, 'Invalid role.');
    let permissions = [];
    if (b.permissions !== undefined) {
      permissions = cleanPermissions(b.permissions);
      if (!permissions) return fail(res, 400, 'permissions must be a list of strings.');
    }
    const passwordHash = await hashPassword(b.password);
    const u = await User.create({
      fullName, email, username, passwordHash, role, permissions, isActive: true,
      companyName: String(b.companyName || req.user.companyName || '').trim() || req.user.companyName,
    });
    await logAudit({ entityType: 'User', entityId: u._id, entityNumber: u.username, action: 'CREATE', reason: 'User created', after: snap(u), performedBy: req.user._id });
    res.status(201).json({ success: true, data: toDto(u) });
  } catch (err) {
    if (err.statusCode === 400) return fail(res, 400, err.message);
    if (dup(err, res)) return;
    next(err);
  }
}

// PATCH /api/users/:id  (SUPER_ADMIN): fullName, email, role, permissions, isActive
async function update(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid user id.');
    const u = await User.findById(req.params.id);
    if (!u) return fail(res, 404, 'User not found.');
    const b = req.body || {};
    const before = snap(u);
    const self = String(u._id) === String(req.user._id);

    if (b.fullName !== undefined) {
      const v = String(b.fullName).trim();
      if (!v) return fail(res, 400, 'fullName cannot be empty.');
      u.fullName = v;
    }
    if (b.email !== undefined) {
      const v = String(b.email).trim().toLowerCase();
      if (!/^\S+@\S+\.\S+$/.test(v)) return fail(res, 400, 'Invalid email.');
      u.email = v;
    }
    if (b.permissions !== undefined) {
      const p = cleanPermissions(b.permissions);
      if (!p) return fail(res, 400, 'permissions must be a list of strings.');
      u.permissions = p;
    }
    let loseAdmin = false;
    if (b.role !== undefined) {
      const r = String(b.role).toUpperCase();
      if (!ROLES.includes(r)) return fail(res, 400, 'Invalid role.');
      if (r !== u.role && u.role === 'SUPER_ADMIN') loseAdmin = true;
      u.role = r;
    }
    let deactivating = false;
    if (b.isActive !== undefined) {
      if (typeof b.isActive !== 'boolean') return fail(res, 400, 'isActive must be true or false.');
      if (!b.isActive && u.isActive) { deactivating = true; if (u.role === 'SUPER_ADMIN') loseAdmin = true; }
      u.isActive = b.isActive;
    }
    if (self && (deactivating || (b.role !== undefined && before.role === 'SUPER_ADMIN' && u.role !== 'SUPER_ADMIN'))) {
      return fail(res, 400, 'You cannot deactivate or demote your own account.');
    }
    if (loseAdmin && before.role === 'SUPER_ADMIN' && before.isActive && (await otherActiveSuperAdmins(u._id)) === 0) {
      return fail(res, 400, 'There must be at least one active super admin.');
    }
    await u.save();
    if (deactivating) await RefreshToken.updateMany({ userId: u._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
    await logAudit({ entityType: 'User', entityId: u._id, entityNumber: u.username, action: 'UPDATE', reason: deactivating ? 'User deactivated' : 'User updated', before, after: snap(u), performedBy: req.user._id });
    res.json({ success: true, data: toDto(u) });
  } catch (err) {
    if (dup(err, res)) return;
    next(err);
  }
}

// POST /api/users/:id/reset-password  (SUPER_ADMIN): { password }
async function resetPassword(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid user id.');
    const u = await User.findById(req.params.id);
    if (!u) return fail(res, 404, 'User not found.');
    u.passwordHash = await hashPassword((req.body || {}).password);
    await u.save();
    await RefreshToken.updateMany({ userId: u._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
    await logAudit({ entityType: 'User', entityId: u._id, entityNumber: u.username, action: 'UPDATE', reason: 'Password reset by admin', after: { passwordUpdatedAt: new Date() }, performedBy: req.user._id });
    res.json({ success: true, message: 'Password updated.' });
  } catch (err) {
    if (err.statusCode === 400) return fail(res, 400, err.message);
    next(err);
  }
}

module.exports = { roles, list, get, create, update, resetPassword, toDto, ROLES };
