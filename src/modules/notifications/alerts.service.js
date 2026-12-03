const Product = require('../inventory/product');
const Invoice = require('../invoices/invoice');
const Customer = require('../customers/customer');
const { loadLowStock } = require('../settings/settings.service');
const { notifyRoles } = require('./notifications.service');

const MAX_PER_KIND = 200; // one refresh never floods the list
const today = () => new Date().toISOString().slice(0, 10);

/**
 * Looks for things that need attention and notifies the right roles. Safe to call as often as you like:
 * each notification has a key, so the same one is never created twice (low stock and credit limit: once a day;
 * overdue: once per invoice). Amounts are never converted: each currency is checked on its own.
 * Returns how many notifications were created, by kind.
 */
async function refreshAlerts() {
  const out = { lowStock: 0, creditLimit: 0, overdue: 0 };
  const day = today();

  // Low stock: active products at or under the threshold in Settings (total across warehouses).
  const threshold = await loadLowStock();
  const low = await Product.find({ isActive: { $ne: false }, 'stock.available': { $lte: threshold } }).select('_id sku name stock').limit(MAX_PER_KIND).lean();
  for (const p of low) {
    out.lowStock += await notifyRoles({
      roles: ['WAREHOUSE', 'MANAGER', 'SUPER_ADMIN'], type: 'LOW_STOCK',
      title: `Low stock: ${p.sku} ${p.name} (${p.stock.available} left)`,
      entityType: 'Product', entityId: p._id, dedupeKey: `LOW_STOCK:${p._id}:${day}`,
    });
  }

  // Credit limit reached: the balance in a currency is at or over that currency's limit.
  const custs = await Customer.find({ isActive: { $ne: false } }).select('_id name balances creditLimits').lean();
  let n = 0;
  for (const c of custs) {
    for (const k of ['usd', 'kz']) {
      const lim = c.creditLimits && c.creditLimits[k];
      if (lim === null || lim === undefined || !(lim > 0)) continue;
      if ((c.balances && c.balances[k]) >= lim && n < MAX_PER_KIND) {
        n += 1;
        out.creditLimit += await notifyRoles({
          roles: ['ACCOUNTANT', 'MANAGER', 'SUPER_ADMIN', 'SALES'], type: 'CREDIT_LIMIT_REACHED',
          title: `Credit limit reached: ${c.name} (${k === 'usd' ? 'USD' : 'Kz'})`,
          entityType: 'Customer', entityId: c._id, dedupeKey: `CREDIT_LIMIT_REACHED:${c._id}:${k}:${day}`,
        });
      }
    }
  }

  // Overdue: an open invoice past its due date with something still owed in either currency.
  const start = new Date(`${day}T00:00:00.000Z`);
  const late = await Invoice.find({
    status: { $in: ['UNPAID', 'PARTIAL'] }, dueDate: { $ne: null, $lt: start },
    $or: [{ 'remainingAmount.usd': { $gt: 0 } }, { 'remainingAmount.kz': { $gt: 0 } }],
  }).select('_id number customerNameSnapshot dueDate').sort({ dueDate: 1 }).limit(MAX_PER_KIND).lean();
  for (const i of late) {
    out.overdue += await notifyRoles({
      roles: ['ACCOUNTANT', 'MANAGER', 'SUPER_ADMIN'], type: 'COLLECTION_OVERDUE',
      title: `Overdue: invoice ${i.number} (${i.customerNameSnapshot}) was due ${new Date(i.dueDate).toISOString().slice(0, 10)}`,
      entityType: 'Invoice', entityId: i._id, dedupeKey: `COLLECTION_OVERDUE:${i._id}`,
    });
  }
  return out;
}

module.exports = { refreshAlerts };
