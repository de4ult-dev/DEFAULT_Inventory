const Notification = require('./notification');
const User = require('../users/user');
const { ensureDefault, blockedIds } = require('../warehouses/warehouses.core');

/**
 * Creates one notification for every active user who has one of `roles` and is not blocked from any of
 * `warehouseIds` (null or undefined in the list = the main warehouse). SUPER_ADMIN is never blocked.
 * `exceptUserId` skips the person who did the action. Never throws: a notification problem must not
 * break the real work, so call it after the work is done.
 * Returns the number of notifications created.
 */
async function notifyRoles({ roles, type, title, entityType = '', entityId = null, warehouseIds = [], exceptUserId = null, dedupeKey = null }) {
  try {
    const ids = [];
    for (const w of warehouseIds) ids.push(w ? String(w) : String((await ensureDefault())._id));
    const users = await User.find({ role: { $in: roles }, isActive: true }).select('_id role blockedWarehouseIds').lean();
    let made = 0;
    for (const u of users) {
      if (exceptUserId && String(u._id) === String(exceptUserId)) continue;
      const blocked = blockedIds(u);
      if (ids.some((id) => blocked.includes(id))) continue;
      try {
        await Notification.create({ userId: u._id, type, title, entityType, entityId, dedupeKey: dedupeKey ? `${dedupeKey}` : null });
        made += 1;
      } catch (e) {
        if (!(e && e.code === 11000)) throw e; // same notification already exists
      }
    }
    return made;
  } catch (e) {
    console.error('notification failed:', e && e.message);
    return 0;
  }
}

module.exports = { notifyRoles };
