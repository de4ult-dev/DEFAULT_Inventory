// Module permission model.
// Every request is checked in authMiddleware against the user's level on the module it touches.
// This only ever narrows access: the per-route role lists (authorizeRoles) still apply on top.
//
// Levels, lowest to highest:
//   NONE   no access
//   VIEW   read only (GET)
//   EDIT   create and edit (POST, PUT, PATCH)
//   FULL   everything, including cancelling documents
// "posted_documents" is a separate switch for editing or cancelling posted documents (NONE or FULL).

const LEVELS = ['NONE', 'VIEW', 'EDIT', 'FULL'];
const RANK = Object.fromEntries(LEVELS.map((l, i) => [l, i]));

const MODULES = [
  'dashboard', 'customers', 'suppliers', 'products', 'purchasing', 'sales', 'returns', 'collections',
  'cashboxes', 'expenses', 'reports', 'ai', 'whatsapp', 'users', 'posted_documents', 'audit_log',
];

// First path segment after /api -> module. Paths not listed here are not module-checked.
const PATH_MODULE = {
  dashboard: 'dashboard',
  customers: 'customers',
  suppliers: 'suppliers',
  'supplier-payments': 'suppliers',
  products: 'products',
  containers: 'purchasing',
  purchases: 'purchasing',
  transfers: 'products',
  warehouses: 'products',
  'warehouse-transfers': 'products',
  invoices: 'sales',
  proformas: 'sales',
  exchanges: 'sales',
  returns: 'returns',
  collections: 'collections',
  cashboxes: 'cashboxes',
  expenses: 'expenses',
  reports: 'reports',
  chat: 'ai',
  whatsapp: 'whatsapp',
  users: 'users',
  'opening-balances': 'cashboxes',
  'audit-logs': 'audit_log',
};

// Modules whose documents get "posted": editing or cancelling them also needs posted_documents.
const POSTED_MODULES = new Set(['sales', 'returns', 'collections', 'expenses', 'suppliers', 'purchasing', 'products']);

const full = () => Object.fromEntries(MODULES.map((m) => [m, 'FULL']));

// Defaults per role. The existing roles keep their current access (their route role lists decide the rest).
// CONTROLLER: reports and the dashboard, read only.
const ROLE_DEFAULTS = {
  SUPER_ADMIN: full(),
  MANAGER: full(),
  ACCOUNTANT: full(),
  SALES: full(),
  WAREHOUSE: full(),
  VIEWER: full(),
  CONTROLLER: {
    ...Object.fromEntries(MODULES.map((m) => [m, 'NONE'])),
    dashboard: 'VIEW',
    reports: 'VIEW',
  },
};

const isLevel = (v) => typeof v === 'string' && LEVELS.includes(v);

// Returns the cleaned override map, or null when it is invalid.
function cleanOverrides(input) {
  if (input === null || input === undefined) return {};
  if (typeof input !== 'object' || Array.isArray(input)) return null;
  const out = {};
  for (const [mod, level] of Object.entries(input)) {
    const lv = String(level).toUpperCase();
    if (!MODULES.includes(mod) || !isLevel(lv)) return null;
    if (mod === 'posted_documents' && lv !== 'NONE' && lv !== 'FULL') return null;
    out[mod] = lv;
  }
  return out;
}

// Effective level of a user (a plain object or document) on a module.
function levelFor(user, mod) {
  if (!user) return 'NONE';
  if (user.role === 'SUPER_ADMIN') return 'FULL';
  const own = user.modulePermissions && user.modulePermissions[mod];
  if (isLevel(own)) return own;
  const base = ROLE_DEFAULTS[user.role];
  return (base && base[mod]) || 'NONE';
}

function effectivePermissions(user) {
  return Object.fromEntries(MODULES.map((m) => [m, levelFor(user, m)]));
}

function moduleForPath(originalUrl) {
  const m = /^\/api\/([^/?]+)/.exec(String(originalUrl || ''));
  return m ? PATH_MODULE[m[1]] || null : null;
}

// What a request needs: { module, level, posted } or null when it is not module-checked.
function requirementFor(req) {
  const mod = moduleForPath(req.originalUrl);
  if (!mod) return null;
  const path = String(req.originalUrl).split('?')[0].replace(/\/+$/, '');
  const method = String(req.method).toUpperCase();
  const isRead = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
  const cancels = /\/cancel$/.test(path);
  let level = isRead ? 'VIEW' : 'EDIT';
  if (cancels) level = 'FULL';
  const isDraft = /\/drafts(\/|$)/.test(path);
  const posted = !isDraft && POSTED_MODULES.has(mod) && (cancels || method === 'PUT' || method === 'PATCH' || method === 'DELETE');
  return { module: mod, level, posted };
}

// Returns null when allowed, otherwise a message.
function denial(user, req) {
  const need = requirementFor(req);
  if (!need) return null;
  if (RANK[levelFor(user, need.module)] < RANK[need.level]) {
    return 'You do not have permission to perform this action.';
  }
  if (need.posted && levelFor(user, 'posted_documents') === 'NONE') {
    return 'You do not have permission to edit or cancel posted documents.';
  }
  return null;
}

module.exports = { LEVELS, MODULES, ROLE_DEFAULTS, cleanOverrides, levelFor, effectivePermissions, requirementFor, denial };
