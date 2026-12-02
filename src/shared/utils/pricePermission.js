// Single source of truth for who may override a unit price (invoices, returns, transfers).
// The decision comes ONLY from the authenticated user's role (req.user.role, loaded from the
// database by the auth middleware). Never pass a flag or field from the request body here.
const PRICE_OVERRIDE_ROLES = Object.freeze(['SUPER_ADMIN', 'MANAGER']);

function canOverridePrice(userRole) {
  return typeof userRole === 'string' && PRICE_OVERRIDE_ROLES.includes(userRole);
}

module.exports = { PRICE_OVERRIDE_ROLES, canOverridePrice };
