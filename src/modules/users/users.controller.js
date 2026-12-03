const crypto = require('crypto');
const Warehouse = require('../warehouses/warehouse');
const mongoose = require('mongoose');
const User = require('./user');
const perms = require('../../shared/permissions');
const RefreshToken = require('../auth/refreshToken');
const { hashPassword } = require('../auth/auth.service');
const { logAudit } = require('../../shared/services/audit.service');

const ROLES = ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'SALES', 'WAREHOUSE', 'VIEWER', 'CONTROLLER'];
const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function toDto(u) {
  return {
    id: String(u._id),
    fullName: u.fullName,
    email: u.email,
    phone: u.phone || '',
    companyName: u.companyName,
    username: u.username,
    role: u.role,
    permissions: u.permissions || [],
    modulePermissions: u.modulePermissions || {},
    effectivePermissions: perms.effectivePermissions(u),
    isActive: !!u.isActive,
    blockedWarehouseIds: (u.blockedWarehouseIds || []).map(String),

    aiAccess: u.aiAccess || 'NONE',
    lastLoginAt: u.lastLoginAt || null,
    status: !u.isActive ? 'SUSPENDED' : u.lockedAt ? 'LOCKED' : 'ACTIVE',
    failedLoginAttempts: u.failedLoginAttempts || 0,
    lockedAt: u.lockedAt || null,
    mustChangePassword: !!u.mustChangePassword,
    createdAt: u.createdAt,
  };
}
// What gets written to the audit log: never a password or hash.
const snap = (u) => ({ fullName: u.fullName, email: u.email, username: u.username, role: u.role, permissions: u.permissions || [], modulePermissions: u.modulePermissions || {}, isActive: !!u.isActive, blockedWarehouseIds: (u.blockedWarehouseIds || []).map(String), aiAccess: u.aiAccess || 'NONE' });

// Temporary password: 12 characters, no look-alike characters (0/O, 1/l/I). Shown once to the admin.
const TEMP_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
function generateTempPassword(len = 12) {
  let out = '';
  for (let i = 0; i < len; i += 1) out += TEMP_CHARS[crypto.randomInt(TEMP_CHARS.length)];
  return out;
}

const revokeSessions = (userId) => RefreshToken.updateMany({ userId, revokedAt: null }, { $set: { revokedAt: new Date() } });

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

// GET /api/users/permissions/matrix: modules, levels and the default level of each role
async function matrix(req, res) {
  res.json({
    success: true,
    data: {
      levels: perms.LEVELS,
      modules: perms.MODULES,
      roles: Object.fromEntries(ROLES.map((r) => [r, perms.effectivePermissions({ role: r })])),
    },
  });
}

// GET /api/users/:id
async function get(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid user id.');
    const u = await User.findById(req.params.id).lean();
    if (!u) return fail(res, 404, 'User not found.');
    // The edit form's warehouse boxes: the warehouses this user may use, worked out from the blocked list.
    const all = await Warehouse.find({}).select('_id').lean();
    const blocked = new Set((u.blockedWarehouseIds || []).map(String));
    const data = toDto(u);
    data.warehouseIds = all.map((w) => String(w._id)).filter((id) => !blocked.has(id));
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

// POST /api/users  (SUPER_ADMIN)
async function create(req, res, next) {
  try {
    const b = req.body || {};
    const fullName = String(b.fullName || '').trim();
    const email = String(b.email || '').trim().toLowerCase();
    const username = String(b.username || '').trim().toLowerCase();
    const temp = b.generateTemporaryPassword === true;
    if (!fullName || !email || !username || (!b.password && !temp)) return fail(res, 400, 'fullName, email, username and password (or generateTemporaryPassword) are required.');
    if (!/^\S+@\S+\.\S+$/.test(email)) return fail(res, 400, 'Invalid email.');
    const role = String(b.role || 'SALES').toUpperCase();
    if (!ROLES.includes(role)) return fail(res, 400, 'Invalid role.');
    let permissions = [];
    if (b.permissions !== undefined) {
      permissions = cleanPermissions(b.permissions);
      if (!permissions) return fail(res, 400, 'permissions must be a list of strings.');
    }
    let modulePermissions = {};
    if (b.modulePermissions !== undefined) {
      modulePermissions = perms.cleanOverrides(b.modulePermissions);
      if (!modulePermissions) return fail(res, 400, 'modulePermissions must map a module to NONE, VIEW, EDIT or FULL.');
    }
    const tempPassword = temp ? generateTempPassword() : null;
    const passwordHash = await hashPassword(temp ? tempPassword : b.password);
    const allowed = await allowedWarehouses(b.warehouseIds);
    if (allowed.error) return fail(res, 400, allowed.error);
    const u = await User.create({
      fullName, email, username, passwordHash, role, permissions, modulePermissions,
      isActive: b.isActive === undefined ? true : b.isActive !== false,
      phone: String(b.phone || '').trim().slice(0, 40),
      blockedWarehouseIds: allowed.blocked,
      mustChangePassword: temp || b.mustChangePassword === true,
      companyName: String(b.companyName || req.user.companyName || '').trim() || req.user.companyName,
    });
    await logAudit({ entityType: 'User', entityId: u._id, entityNumber: u.username, action: 'CREATE', reason: 'User created', after: snap(u), performedBy: req.user._id });
    res.status(201).json({ success: true, data: toDto(u), ...(temp ? { temporaryPassword: tempPassword } : {}) });
  } catch (err) {
    if (err.statusCode === 400) return fail(res, 400, err.message);
    if (dup(err, res)) return;
    next(err);
  }
}

// The form lists the warehouses a user may use; the model stores the ones they may not, so the two are turned
// around here. SUPER_ADMIN is never blocked, so the list is ignored for that role.
async function allowedWarehouses(ids) {
  if (ids === undefined || ids === null) return { blocked: undefined };
  if (!Array.isArray(ids)) return { error: 'warehouseIds must be a list of warehouse ids.' };
  if (ids.some((x) => !validId(x))) return { error: 'warehouseIds must be a list of warehouse ids.' };
  const all = await Warehouse.find({}).select('_id').lean();
  const keep = new Set(ids.map(String));
  if (ids.length && (await Warehouse.countDocuments({ _id: { $in: ids } })) !== ids.length) return { error: 'Unknown warehouse in warehouseIds.' };
  return { blocked: all.map((w) => String(w._id)).filter((id) => !keep.has(id)) };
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
    if (b.phone !== undefined) u.phone = String(b.phone || '').trim().slice(0, 40);
    if (b.warehouseIds !== undefined) {
      const allowed = await allowedWarehouses(b.warehouseIds);
      if (allowed.error) return fail(res, 400, allowed.error);
      if (allowed.blocked) u.blockedWarehouseIds = allowed.blocked;
    }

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
    if (b.modulePermissions !== undefined) {
      const mp = perms.cleanOverrides(b.modulePermissions);
      if (!mp) return fail(res, 400, 'modulePermissions must map a module to NONE, VIEW, EDIT or FULL.');
      u.modulePermissions = mp;
      u.markModified('modulePermissions');
    }
    if (b.blockedWarehouseIds !== undefined) {
      const ids = Array.isArray(b.blockedWarehouseIds) ? [...new Set(b.blockedWarehouseIds.map(String))] : null;
      if (!ids || ids.some((x) => !validId(x))) return fail(res, 400, 'blockedWarehouseIds must be a list of warehouse ids.');
      if ((await Warehouse.countDocuments({ _id: { $in: ids } })) !== ids.length) return fail(res, 400, 'Unknown warehouse in blockedWarehouseIds.');
      u.blockedWarehouseIds = ids;
    }
    if (b.aiAccess !== undefined) {
      // Only a SUPER_ADMIN reaches this route; checked again here so it stays true if the route changes.
      if (req.user.role !== 'SUPER_ADMIN') return fail(res, 403, 'Only a super admin can set AI access.');
      const a = String(b.aiAccess).toUpperCase();
      if (!['NONE', 'READ', 'ACTIONS'].includes(a)) return fail(res, 400, 'aiAccess must be NONE, READ or ACTIONS.');
      u.aiAccess = a;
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
    if (deactivating) { await User.updateOne({ _id: u._id }, { $inc: { tokenVersion: 1 } }); await revokeSessions(u._id); }
    await logAudit({ entityType: 'User', entityId: u._id, entityNumber: u.username, action: 'UPDATE', reason: deactivating ? 'User deactivated' : 'User updated', before, after: snap(u), performedBy: req.user._id });
    res.json({ success: true, data: toDto(u) });
  } catch (err) {
    if (dup(err, res)) return;
    next(err);
  }
}

// POST /api/users/:id/reset-password  (SUPER_ADMIN)
// { password, mustChangePassword? } or { generateTemporaryPassword: true } (the temporary password is returned once).
// Also unlocks the account and signs the user out everywhere.
async function resetPassword(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid user id.');
    const u = await User.findById(req.params.id);
    if (!u) return fail(res, 404, 'User not found.');
    const b = req.body || {};
    const temp = b.generateTemporaryPassword === true;
    const tempPassword = temp ? generateTempPassword() : null;
    u.passwordHash = await hashPassword(temp ? tempPassword : b.password);
    u.mustChangePassword = temp || b.mustChangePassword === true;
    u.failedLoginAttempts = 0;
    u.lockedAt = null;
    u.tokenVersion = Number(u.tokenVersion || 0) + 1;
    await u.save();
    await revokeSessions(u._id);
    await logAudit({ entityType: 'User', entityId: u._id, entityNumber: u.username, action: 'UPDATE', reason: 'Password reset by admin', after: { passwordUpdatedAt: new Date(), mustChangePassword: u.mustChangePassword }, performedBy: req.user._id });
    res.json({ success: true, message: 'Password updated.', ...(temp ? { temporaryPassword: tempPassword } : {}) });
  } catch (err) {
    if (err.statusCode === 400) return fail(res, 400, err.message);
    next(err);
  }
}

// POST /api/users/:id/unlock  (SUPER_ADMIN)
async function unlock(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid user id.');
    const u = await User.findById(req.params.id);
    if (!u) return fail(res, 404, 'User not found.');
    if (!u.lockedAt && !u.failedLoginAttempts) return fail(res, 400, 'Account is not locked.');
    u.lockedAt = null;
    u.failedLoginAttempts = 0;
    await u.save();
    await logAudit({ entityType: 'User', entityId: u._id, entityNumber: u.username, action: 'UPDATE', reason: 'Account unlocked by admin', after: { locked: false }, performedBy: req.user._id });
    res.json({ success: true, data: toDto(u) });
  } catch (err) { next(err); }
}

// POST /api/users/:id/sign-out-all  (SUPER_ADMIN): ends every session of the user
async function signOutAll(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid user id.');
    const u = await User.findById(req.params.id);
    if (!u) return fail(res, 404, 'User not found.');
    u.tokenVersion = Number(u.tokenVersion || 0) + 1;
    await u.save();
    await revokeSessions(u._id);
    await logAudit({ entityType: 'User', entityId: u._id, entityNumber: u.username, action: 'UPDATE', reason: 'All sessions ended by admin', after: { sessionsEndedAt: new Date() }, performedBy: req.user._id });
    res.json({ success: true, message: 'All sessions ended.' });
  } catch (err) { next(err); }
}

module.exports = { roles, matrix, list, get, create, update, resetPassword, unlock, signOutAll, toDto, ROLES };
