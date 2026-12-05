// The text of an audit entry in a language other than the sentence the caller wrote.
// Every entry keeps the sentence it was written with (`reason`) so older rows and the English page read
// exactly as before; this adds a key a client can translate and an Arabic sentence built from the
// entity type, the action and the document number.
const { TYPES } = require('./entityTypes');

const ACTION_AR = {
    CREATE: 'إنشاء',
    UPDATE: 'تعديل',
    DELETE: 'حذف',
    POST: 'ترحيل',
    RECEIVE: 'استلام',
    CANCEL: 'إلغاء',
    REVERSE: 'عكس القيد',
    OVERRIDE: 'تجاوز',
    TRANSFER: 'تحويل',
    APPLY_CREDIT: 'تطبيق رصيد',
    CREDIT_ADD: 'إضافة رصيد',
    CREDIT_DEDUCT: 'خصم رصيد',
    REPLACE_DAMAGED: 'استبدال تالف',
    AI_CALL: 'طلب من المساعد',
};

const entityAr = (entityType) => (TYPES[entityType] ? TYPES[entityType].ar : '');
const actionAr = (action) => ACTION_AR[String(action || '').toUpperCase()] || '';

/** The stable key a client can translate itself, e.g. "Proforma:CREATE". */
function reasonKeyFor(entityType, action) {
    if (!entityType || !action) return '';
    return `${entityType}:${String(action).toUpperCase()}`;
}

/**
 * An Arabic sentence for one entry: "إنشاء عرض سعر PRO-000012".
 * Returns '' when the entity type or the action has no Arabic name, so nothing is invented; the caller
 * then falls back to the sentence it already stores.
 */
function reasonArFor({ entityType, action, entityNumber } = {}) {
    const a = actionAr(action);
    const e = entityAr(entityType);
    if (!a || !e) return '';
    const ref = /^[0-9a-f]{24}$/i.test(String(entityNumber || '').trim()) ? '' : String(entityNumber || '').trim();
    return ref ? `${a} ${e} ${ref}` : `${a} ${e}`;
}

module.exports = { ACTION_AR, actionAr, entityAr, reasonKeyFor, reasonArFor };
