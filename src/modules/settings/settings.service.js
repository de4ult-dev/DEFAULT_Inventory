const Settings = require('./settings');

const DEFAULT_LOW_STOCK = 5;
let cachedLowStock = DEFAULT_LOW_STOCK;

// Sync read for code that builds DTOs. Refreshed by loadLowStock() and by every settings update.
const lowStockThreshold = () => cachedLowStock;

async function loadLowStock() {
  const s = await Settings.findOne({ key: 'main' }).select('lowStockThreshold').lean();
  cachedLowStock = s && Number.isFinite(s.lowStockThreshold) ? s.lowStockThreshold : DEFAULT_LOW_STOCK;
  return cachedLowStock;
}
const setCachedLowStock = (n) => { cachedLowStock = n; };

// The settings document, created from the first user's company name on first read.
async function getSettings() {
  let s = await Settings.findOne({ key: 'main' });
  if (!s) {
    try {
      s = await Settings.create({ key: 'main' });
    } catch (e) {
      if (e && e.code === 11000) s = await Settings.findOne({ key: 'main' });
      else throw e;
    }
  }
  return s;
}

module.exports = { getSettings, loadLowStock, lowStockThreshold, setCachedLowStock, DEFAULT_LOW_STOCK };
