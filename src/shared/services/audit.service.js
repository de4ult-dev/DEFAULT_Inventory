const AuditLog = require('../models/auditLog');
const { reasonKeyFor, reasonArFor } = require('../audit/auditText');

// The party and the money of an entry, read from the document snapshot it already carries, so the audit
// page can show a Party column and an Amount column and filter by currency without a change at every call.
const PARTY_KEYS = [
  'supplierName', 'supplierNameSnapshot', 'customerName', 'customerNameSnapshot', 'partyName',
  'cashboxName', 'cashboxNameSnapshot', 'warehouseName', 'warehouse', 'from', 'to', 'name', 'fullName', 'username',
];
const AMOUNT_KEYS = ['totalAmount', 'amount', 'paidAmount', 'goodsAmount', 'paid', 'totals', 'total'];
const CURRENCY_KEYS = ['currency', 'paidCurrency', 'stockCurrency'];

function pickParty(src) {
  if (!src || typeof src !== 'object') return '';
  for (const k of PARTY_KEYS) {
    const v = src[k];
    // never a raw id in the Party column
    if (typeof v === 'string' && v.trim() && !/^[0-9a-f]{24}$/i.test(v.trim())) return v.trim();
  }
  return '';
}

function pickMoney(src) {
  if (!src || typeof src !== 'object') return { amount: null, currency: null };
  for (const k of AMOUNT_KEYS) {
    const v = src[k];
    if (v === null || v === undefined) continue;
    if (typeof v === 'number' && Number.isFinite(v) && v !== 0) {
      const cur = CURRENCY_KEYS.map((c) => src[c]).find((c) => c === 'USD' || c === 'Kz') || null;
      return { amount: v, currency: cur };
    }
    // { usd, kz }: the currency that is not zero is the one this document is in. Never summed.
    if (typeof v === 'object' && (v.usd !== undefined || v.kz !== undefined)) {
      const usd = Number(v.usd) || 0;
      const kz = Number(v.kz) || 0;
      if (usd !== 0) return { amount: usd, currency: 'USD' };
      if (kz !== 0) return { amount: kz, currency: 'Kz' };
      // both zero: this key says nothing about the money, keep looking at the others
      continue;
    }
  }
  return { amount: null, currency: null };
}

async function logAudit(
  {
    entityType,
    entityId = null,
    entityNumber = '',
    action,
    reason = '',
    before = null,
    after = null,
    performedBy = null,
    timestamp = new Date(),
    party = null,
    amount = null,
    currency = null,
    // Optional: a caller that already has a translated or structured reason passes it in. Otherwise it is
    // worked out from the type, the action and the number, and `reason` stays exactly as written.
    reasonKey = null,
    reasonAr = null,
    reasonParams = null,
  },
  session = null
) {
  const source = after && typeof after === 'object' ? after : before;
  const money = pickMoney(source);
  const payload = {
    entityType,
    entityId,
    entityNumber,
    action,
    reason,
    before,
    after,
    performedBy,
    timestamp,
    reasonKey: reasonKey !== null && reasonKey !== undefined ? String(reasonKey) : reasonKeyFor(entityType, action),
    reasonAr: reasonAr !== null && reasonAr !== undefined ? String(reasonAr) : reasonArFor({ entityType, action, entityNumber }),
    reasonParams: reasonParams !== null && reasonParams !== undefined ? reasonParams : { entityType, action, entityNumber: entityNumber || '' },
    party: party !== null && party !== undefined ? String(party) : pickParty(source),
    amount: amount !== null && amount !== undefined ? amount : money.amount,
    currency: currency !== null && currency !== undefined ? currency : money.currency,
  };

  if (session) {
    const [created] = await AuditLog.create([payload], { session });
    return created;
  }

  return AuditLog.create(payload);
}

module.exports = { logAudit };