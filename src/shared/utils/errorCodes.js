// Every error answer keeps its English `message` and also carries a stable `code`, so the screen can translate by code
// (Arabic or English) without reading the English text. Codes never change once released; new ones may be added.
// The code comes from the message of the error, in one place, so every module gets it.
const RULES = [
  [/^Insufficient .*credit balance/i, 'INSUFFICIENT_CREDIT'],
  [/^Insufficient balance in/i, 'INSUFFICIENT_CASH'],
  [/^Insufficient .*stock/i, 'INSUFFICIENT_STOCK'],
  [/exceeds credit limit/i, 'CREDIT_LIMIT_EXCEEDED'],
  [/account is locked/i, 'ACCOUNT_LOCKED'],
  [/must change your password|change-password/i, 'PASSWORD_CHANGE_REQUIRED'],
  [/do not have access to this warehouse/i, 'WAREHOUSE_ACCESS_DENIED'],
  [/manager approval is required|not permitted for your role|insufficient permissions|only .*(super admin|manager)/i, 'ROLE_NOT_ALLOWED'],
  [/exceeds remaining balance/i, 'ALLOCATION_EXCEEDS_BALANCE'],
  [/opening balance is locked|opening balance can no longer be set/i, 'OPENING_BALANCE_LOCKED'],
  [/already has an opening balance/i, 'OPENING_BALANCE_EXISTS'],
  [/exchangeRate .*required|rate is required/i, 'EXCHANGE_RATE_REQUIRED'],
  [/already cancelled/i, 'ALREADY_CANCELLED'],
  [/already (exists|in use|taken)|is already in use/i, 'ALREADY_EXISTS'],
  [/is inactive|is switched off/i, 'INACTIVE'],
  [/^Invalid .* id\.?$|^Invalid [a-zA-Z]*Id\.?$/i, 'INVALID_ID'],
  [/^Invalid (to |from )?date|^Invalid (from|to)\.?$/i, 'INVALID_DATE'],
  [/greater than zero/i, 'AMOUNT_MUST_BE_POSITIVE'],
  [/must be USD or Kz|invalid .*currency/i, 'INVALID_CURRENCY'],
  [/zakat rate is not configured/i, 'ZAKAT_RATE_NOT_SET'],
  [/ not found\.?$|^not found/i, 'NOT_FOUND'],
];
const BY_STATUS = { 400: 'BAD_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 409: 'CONFLICT', 410: 'GONE', 413: 'TOO_LARGE', 429: 'TOO_MANY_REQUESTS' };

function codeFor(status, message) {
  const m = String(message || '');
  for (const [rx, code] of RULES) if (rx.test(m)) return code;
  return BY_STATUS[status] || (status >= 500 ? 'SERVER_ERROR' : 'ERROR');
}

// Adds `code` to every { success: false, message } answer, whichever module sent it.
function errorCodeMiddleware(req, res, next) {
  const json = res.json.bind(res);
  res.json = (body) => {
    if (body && typeof body === 'object' && !Array.isArray(body) && body.success === false && typeof body.message === 'string' && body.code === undefined) {
      return json({ ...body, code: codeFor(res.statusCode, body.message) });
    }
    return json(body);
  };
  next();
}

module.exports = { codeFor, errorCodeMiddleware, RULES };
