const User = require('../users/user');
const { getSettings, setCachedLowStock } = require('./settings.service');
const { logAudit } = require('../../shared/services/audit.service');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const COMPANY_FIELDS = ['name', 'legalName', 'phone', 'email', 'address', 'city', 'country', 'taxId', 'logoUrl'];

function toDto(s, fallbackName = '') {
  const c = s.company || {};
  return {
    company: {
      name: c.name || fallbackName,
      legalName: c.legalName || '',
      phone: c.phone || '',
      email: c.email || '',
      address: c.address || '',
      city: c.city || '',
      country: c.country || '',
      taxId: c.taxId || '',
      logoUrl: c.logoUrl || '',
    },
    invoiceFooter: s.invoiceFooter || '',
    lowStockThreshold: s.lowStockThreshold,
    // The rate the zakat panel works with. null means nobody has configured one yet, which is not the
    // same as an explicit 0 (configured, no zakat).
    zakatRate: Number.isFinite(s.zakatRate) ? s.zakatRate : null,
    zakatConfigured: Number.isFinite(s.zakatRate),
    updatedAt: s.updatedAt,
  };
}

// Until someone types a company name, show the one from the first account.
async function fallbackCompanyName() {
  const first = await User.findOne({}).sort({ createdAt: 1 }).select('companyName').lean();
  return first ? first.companyName || '' : '';
}

// GET /api/settings
async function get(req, res, next) {
  try {
    const s = await getSettings();
    res.json({ success: true, data: toDto(s, await fallbackCompanyName()) });
  } catch (e) { next(e); }
}

// PUT /api/settings   partial: { company:{...}, invoiceFooter, lowStockThreshold }   (SUPER_ADMIN)
async function update(req, res, next) {
  try {
    const b = req.body || {};
    const s = await getSettings();
    const before = toDto(s);

    if (b.company !== undefined) {
      if (!b.company || typeof b.company !== 'object' || Array.isArray(b.company)) return fail(res, 400, 'company must be an object.');
      for (const k of Object.keys(b.company)) {
        if (!COMPANY_FIELDS.includes(k)) return fail(res, 400, `Unknown company field: ${k}.`);
        if (typeof b.company[k] !== 'string') return fail(res, 400, `company.${k} must be text.`);
      }
      if (b.company.name !== undefined && !b.company.name.trim()) return fail(res, 400, 'Company name cannot be empty.');
      if (b.company.email && !/^\S+@\S+\.\S+$/.test(b.company.email.trim())) return fail(res, 400, 'Invalid company email.');
      if (b.company.logoUrl && !/^(https?:\/\/|\/)\S+$/i.test(b.company.logoUrl.trim())) return fail(res, 400, 'logoUrl must be an http(s) link or a path.');
      for (const k of Object.keys(b.company)) s.company[k] = b.company[k];
    }
    if (b.invoiceFooter !== undefined) {
      if (typeof b.invoiceFooter !== 'string' || b.invoiceFooter.length > 500) return fail(res, 400, 'invoiceFooter must be text up to 500 characters.');
      s.invoiceFooter = b.invoiceFooter;
    }
    if (b.lowStockThreshold !== undefined) {
      const n = b.lowStockThreshold;
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 100000) return fail(res, 400, 'lowStockThreshold must be a whole number from 0 to 100000.');
      s.lowStockThreshold = n;
    }
    if (b.zakatRate !== undefined) {
      const r = b.zakatRate;
      // null clears the rate back to "not configured"; a number from 0 to 100 sets it, and 0 is kept as 0.
      if (r === null) s.zakatRate = null;
      else if (typeof r !== 'number' || !Number.isFinite(r) || r < 0 || r > 100) return fail(res, 400, 'zakatRate must be a number from 0 to 100, or null to clear it.');
      else s.zakatRate = Math.round(r * 100) / 100;
    }
    s.updatedBy = req.user._id;
    await s.save();
    setCachedLowStock(s.lowStockThreshold);
    await logAudit({ entityType: 'Settings', entityId: s._id, entityNumber: 'main', action: 'UPDATE', reason: 'Settings updated', before, after: toDto(s), performedBy: req.user._id });
    res.json({ success: true, data: toDto(s, await fallbackCompanyName()) });
  } catch (e) { next(e); }
}

module.exports = { get, update };
