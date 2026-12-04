const ExpenseCategory = require('./expenseCategory');
const Expense = require('./expense');
const { getNextSequence } = require('../../shared/services/sequence.service');
const { logAudit } = require('../../shared/services/audit.service');

const DEFAULTS = [
  ['RENT', 'Rent'], ['SALARIES', 'Salaries'], ['UTILITIES', 'Utilities'], ['TRANSPORT', 'Transport'],
  ['OFFICE', 'Office'], ['MAINTENANCE', 'Maintenance'], ['OTHER', 'Other'],
];

const httpErr = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const cleanCur = (c) => {
  if (c === undefined || c === null || c === '') return null;
  const u = String(c).trim().toUpperCase();
  if (u === 'USD') return 'USD';
  if (u === 'KZ') return 'Kz';
  throw httpErr(400, 'defaultCurrency must be USD or Kz.');
};

async function ensureDefaults() {
  if ((await ExpenseCategory.estimatedDocumentCount()) > 0) return;
  for (const [code, name] of DEFAULTS) {
    await ExpenseCategory.updateOne({ code }, { $setOnInsert: { code, name, isSystem: true, isActive: true } }, { upsert: true });
  }
}

// The zakat panel files its expense under ZAKAT. Databases created before this patch already have
// their category list, so the code is added the first time a zakat expense is recorded.
async function ensureZakatCategory() {
  // Defaults first: creating ZAKAT on an empty list would otherwise stop the defaults from seeding.
  await ensureDefaults();
  await ExpenseCategory.updateOne(
    { code: 'ZAKAT' },
    { $setOnInsert: { code: 'ZAKAT', name: 'Zakat', isSystem: true, isActive: true } },
    { upsert: true }
  );
}

async function listCategories({ includeInactive = false } = {}) {
  await ensureDefaults();
  const rows = await ExpenseCategory.find(includeInactive ? {} : { isActive: true }).sort({ isSystem: -1, name: 1 }).lean();
  const counts = await Expense.aggregate([{ $group: { _id: '$category', n: { $sum: 1 } } }]);
  const n = Object.fromEntries(counts.map((c) => [c._id, c.n]));
  return rows.map((c) => ({
    code: c.code, name: c.name, defaultCurrency: c.defaultCurrency || null,
    isActive: c.isActive, isSystem: !!c.isSystem, expenseCount: n[c.code] || 0,
  }));
}

// Returns the active category for a code, or throws 400.
async function assertActiveCategory(code) {
  await ensureDefaults();
  const c = await ExpenseCategory.findOne({ code: String(code || 'OTHER').trim().toUpperCase() }).lean();
  if (!c) throw httpErr(400, `Invalid expense category: ${code}`);
  if (!c.isActive) throw httpErr(400, `Expense category "${c.name}" is switched off.`);
  return c;
}

async function createCategory({ code, name, defaultCurrency, performedBy = null }) {
  await ensureDefaults();
  const nm = String(name || '').trim();
  if (!nm) throw httpErr(400, 'Category name is required.');
  let cd = String(code || '').trim().toUpperCase();
  if (cd && !/^[A-Z0-9_]{2,30}$/.test(cd)) throw httpErr(400, 'Code must be 2-30 letters, digits or underscores.');
  if (!cd) cd = (await getNextSequence('EXPENSE_CATEGORY', 'CAT')).replace('-', '_');
  if (await ExpenseCategory.exists({ code: cd })) throw httpErr(400, `Category ${cd} already exists.`);
  if (await ExpenseCategory.exists({ name: new RegExp(`^${nm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') })) throw httpErr(400, 'A category with this name already exists.');
  const doc = await ExpenseCategory.create({ code: cd, name: nm, defaultCurrency: cleanCur(defaultCurrency) });
  await logAudit({ entityType: 'ExpenseCategory', entityId: doc._id, entityNumber: doc.code, action: 'CREATE', after: { name: doc.name, defaultCurrency: doc.defaultCurrency }, performedBy });
  return doc;
}

async function updateCategory(code, { name, defaultCurrency, performedBy = null }) {
  await ensureDefaults();
  const doc = await ExpenseCategory.findOne({ code: String(code).toUpperCase() });
  if (!doc) throw httpErr(404, 'Category not found.');
  const before = { name: doc.name, defaultCurrency: doc.defaultCurrency };
  if (name !== undefined) {
    const nm = String(name).trim();
    if (!nm) throw httpErr(400, 'Category name is required.');
    doc.name = nm;
  }
  if (defaultCurrency !== undefined) doc.defaultCurrency = cleanCur(defaultCurrency);
  await doc.save();
  await logAudit({ entityType: 'ExpenseCategory', entityId: doc._id, entityNumber: doc.code, action: 'UPDATE', before, after: { name: doc.name, defaultCurrency: doc.defaultCurrency }, performedBy });
  return doc;
}

async function setCategoryActive(code, isActive, { performedBy = null } = {}) {
  await ensureDefaults();
  const doc = await ExpenseCategory.findOne({ code: String(code).toUpperCase() });
  if (!doc) throw httpErr(404, 'Category not found.');
  if (!isActive && doc.code === 'OTHER') throw httpErr(400, 'The OTHER category cannot be switched off.');
  const before = { isActive: doc.isActive };
  doc.isActive = !!isActive;
  await doc.save();
  await logAudit({ entityType: 'ExpenseCategory', entityId: doc._id, entityNumber: doc.code, action: 'UPDATE', before, after: { isActive: doc.isActive }, performedBy });
  return doc;
}

module.exports = {
  ensureZakatCategory, DEFAULTS, ensureDefaults, listCategories, assertActiveCategory, createCategory, updateCategory, setCategoryActive };
