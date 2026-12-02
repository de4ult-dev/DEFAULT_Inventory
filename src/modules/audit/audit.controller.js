const mongoose = require('mongoose');
const AuditLog = require('../../shared/models/auditLog');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ACTIONS = AuditLog.schema.path('action').enumValues;

function toDto(a) {
  const p = a.performedBy;
  return {
    id: String(a._id),
    timestamp: a.timestamp,
    entityType: a.entityType,
    entityId: a.entityId ? String(a.entityId) : null,
    entityNumber: a.entityNumber || '',
    action: a.action,
    reason: a.reason || '',
    before: a.before === undefined ? null : a.before,
    after: a.after === undefined ? null : a.after,
    performedById: p && p._id ? String(p._id) : p ? String(p) : null,
    performedByName: p && p.fullName ? p.fullName : '',
  };
}

// GET /api/audit-logs?entityType=&entityId=&action=&performedBy=&q=&from=&to=&page=&limit=
async function list(req, res, next) {
  try {
    const { entityType, entityId, action, performedBy, q, from, to } = req.query;
    const filter = {};
    if (entityType) filter.entityType = String(entityType);
    if (entityId) {
      if (!validId(entityId)) return fail(res, 400, 'Invalid entityId.');
      filter.entityId = entityId;
    }
    if (action) {
      const a = String(action).toUpperCase();
      if (!ACTIONS.includes(a)) return fail(res, 400, 'Invalid action.');
      filter.action = a;
    }
    if (performedBy) {
      if (!validId(performedBy)) return fail(res, 400, 'Invalid performedBy.');
      filter.performedBy = performedBy;
    }
    if (q) filter.entityNumber = new RegExp(esc(String(q).trim()), 'i');
    if (from || to) {
      filter.timestamp = {};
      if (from) {
        const d = new Date(from);
        if (isNaN(d)) return fail(res, 400, 'Invalid from date.');
        filter.timestamp.$gte = d;
      }
      if (to) {
        const d = new Date(to);
        if (isNaN(d)) return fail(res, 400, 'Invalid to date.');
        if (/^\d{4}-\d{2}-\d{2}$/.test(String(to))) d.setUTCHours(23, 59, 59, 999);
        filter.timestamp.$lte = d;
      }
      if (filter.timestamp.$gte && filter.timestamp.$lte && filter.timestamp.$gte > filter.timestamp.$lte) return fail(res, 400, 'from must be before to.');
    }
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const [rows, total] = await Promise.all([
      AuditLog.find(filter).sort({ timestamp: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).populate('performedBy', 'fullName').lean(),
      AuditLog.countDocuments(filter),
    ]);
    res.json({ success: true, total, page, limit, count: rows.length, data: rows.map(toDto) });
  } catch (err) { next(err); }
}

// GET /api/audit-logs/meta : values for the filter drop-downs
async function meta(req, res, next) {
  try {
    const entityTypes = (await AuditLog.distinct('entityType')).sort();
    res.json({ success: true, data: { entityTypes, actions: ACTIONS } });
  } catch (err) { next(err); }
}

module.exports = { list, meta };
