const mongoose = require('mongoose');
const Notification = require('./notification');
const { refreshAlerts } = require('./alerts.service');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);

const toDto = (n) => ({
  id: String(n._id),
  type: n.type,
  title: n.title,
  entityType: n.entityType || '',
  entityId: n.entityId ? String(n.entityId) : null,
  read: !!n.readAt,
  readAt: n.readAt || null,
  createdAt: n.createdAt,
});

// GET /api/notifications?unread=true&type=&limit=50   (always only the caller's own)
async function list(req, res, next) {
  try {
    const q = { userId: req.user._id };
    if (String(req.query.unread) === 'true') q.readAt = null;
    if (req.query.type) q.type = String(req.query.type).toUpperCase();
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
    const rows = await Notification.find(q).sort({ createdAt: -1 }).limit(limit).lean();
    const unread = await Notification.countDocuments({ userId: req.user._id, readAt: null });
    res.json({ success: true, total: rows.length, unread, data: rows.map(toDto) });
  } catch (e) { next(e); }
}

// GET /api/notifications/unread-count
async function unreadCount(req, res, next) {
  try {
    const unread = await Notification.countDocuments({ userId: req.user._id, readAt: null });
    res.json({ success: true, data: { unread } });
  } catch (e) { next(e); }
}

// POST /api/notifications/:id/read
async function markRead(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid notification id.');
    const n = await Notification.findOneAndUpdate(
      { _id: req.params.id, userId: req.user._id },
      { $set: { readAt: new Date() } },
      { new: true }
    ).lean();
    if (!n) return fail(res, 404, 'Notification not found.');
    res.json({ success: true, data: toDto(n) });
  } catch (e) { next(e); }
}

// POST /api/notifications/read-all
async function markAllRead(req, res, next) {
  try {
    const r = await Notification.updateMany({ userId: req.user._id, readAt: null }, { $set: { readAt: new Date() } });
    res.json({ success: true, data: { updated: r.modifiedCount || 0 } });
  } catch (e) { next(e); }
}

// POST /api/notifications/refresh  (checks low stock, credit limits and overdue invoices; safe to repeat)
async function refresh(req, res, next) {
  try {
    const created = await refreshAlerts();
    res.json({ success: true, data: { created } });
  } catch (e) { next(e); }
}

module.exports = { refresh, list, unreadCount, markRead, markAllRead };
