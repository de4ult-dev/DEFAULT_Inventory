const crypto = require('crypto');
const mongoose = require('mongoose');
const ShareLink = require('./shareLink');
const User = require('../users/user');
const documents = require('../../shared/export/documents');
const { logAudit } = require('../../shared/services/audit.service');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const TTL_DAYS = 7;
const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const MANAGE_ROLES = ['SUPER_ADMIN', 'MANAGER'];

// What can be shared, how it is read (same permission as the document itself) and how it is printed.
const TYPES = {
  INVOICE: { read: () => require('../invoices/invoices.controller').getOne, print: () => require('../invoices/invoices.controller').exportOne },
  RETURN: { read: () => require('../returns/returns.controller').getOne, print: () => documents.returnInvoice },
  COLLECTION: { read: () => require('../collections/collections.controller').getOne, print: () => documents.collection },
  SUPPLIER_PAYMENT: { read: () => require('../supplier-payments/supplierPayments.controller').getOne, print: () => documents.supplierPayment, roles: ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'VIEWER'] },
  CONTAINER: { read: () => require('../containers/containers.controller').getOne, print: () => documents.container },
  TRANSFER: { read: () => require('../transfers/transfers.controller').getOne, print: () => documents.transfer },
  EXCHANGE: { read: () => require('../exchanges/exchanges.controller').getOne, print: () => documents.exchange },
  CUSTOMER_STATEMENT: { read: () => require('../customers/customers.controller').statement, print: () => documents.customerStatement },
  SUPPLIER_STATEMENT: { read: () => require('../suppliers/suppliers.controller').statement, print: () => documents.supplierStatement },
};

const baseUrl = (req) => (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
const dto = (s) => ({
  id: String(s._id), docType: s.docType, docId: String(s.docId), docNumber: s.docNumber, lang: s.lang,
  expiresAt: s.expiresAt, revokedAt: s.revokedAt || null, active: !s.revokedAt && s.expiresAt > new Date(),
  openCount: s.openCount, lastOpenedAt: s.lastOpenedAt || null, createdAt: s.createdAt,
});

// Makes one link and returns it. Shared by the share endpoint and by the QR printed on a document, so both
// record the same audit row and both honour the same 7-day life.
async function mintShareUrl({ req, type, id, number, lang, user }) {
  const token = crypto.randomBytes(32).toString('base64url');
  const link = await ShareLink.create({
    tokenHash: hash(token), docType: type, docId: id, docNumber: number || '', lang: lang === 'ar' ? 'ar' : 'en',
    createdBy: user._id, expiresAt: new Date(Date.now() + TTL_DAYS * 86400000),
  });
  await logAudit({
    entityType: 'ShareLink', entityId: link._id, entityNumber: link.docNumber, action: 'CREATE',
    reason: `Share link for ${type} ${link.docNumber}`, after: { docType: type, docId: String(id), expiresAt: link.expiresAt }, performedBy: user._id,
  });
  return { link, url: `${baseUrl(req)}/api/shares/public/${token}` };
}

// POST /api/shares  { type, id, lang? }
// The person must be allowed to read that document. The link is shown ONCE, here; only its hash is kept.
async function create(req, res, next) {
  try {
    const b = req.body || {};
    const type = String(b.type || '').toUpperCase();
    const t = TYPES[type];
    if (!t) return fail(res, 400, `type must be one of: ${Object.keys(TYPES).join(', ')}.`);
    if (!validId(b.id)) return fail(res, 400, 'A valid document id is required.');
    if (t.roles && !t.roles.includes(req.user.role)) return fail(res, 403, 'You cannot read this document, so you cannot share it.');
    const got = await documents.capture(t.read(), { params: { id: String(b.id) }, query: {}, user: req.user, headers: {} });
    if (got.status !== 200 || !got.body || !got.body.data) return res.status(got.status).json(got.body);
    const lang = ['ar', 'en'].includes(String(b.lang || '').toLowerCase()) ? String(b.lang).toLowerCase() : 'en';
    const d = got.body.data;
    const party = d.customer || d.supplier || {};
    const number = d.number || d.ref || party.code || party.name || '';
    const { link, url } = await mintShareUrl({ req, type, id: b.id, number, lang, user: req.user });
    const text = `${link.docNumber}\n${url}`;
    res.status(201).json({
      success: true,
      data: { ...dto(link), url, whatsappUrl: `https://wa.me/?text=${encodeURIComponent(text)}` },
    });
  } catch (e) { next(e); }
}

// GET /api/shares?type=&id=  links made for a document (never the secret)
async function list(req, res, next) {
  try {
    const q = {};
    if (req.query.type) q.docType = String(req.query.type).toUpperCase();
    if (req.query.id) { if (!validId(req.query.id)) return fail(res, 400, 'Invalid id.'); q.docId = req.query.id; }
    if (!MANAGE_ROLES.includes(req.user.role)) q.createdBy = req.user._id;
    const rows = await ShareLink.find(q).sort({ createdAt: -1 }).limit(100).lean();
    res.json({ success: true, total: rows.length, data: rows.map(dto) });
  } catch (e) { next(e); }
}

// POST /api/shares/:id/revoke   (the person who made it, or SUPER_ADMIN / MANAGER)
async function revoke(req, res, next) {
  try {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid share id.');
    const s = await ShareLink.findById(req.params.id);
    if (!s) return fail(res, 404, 'Share link not found.');
    if (!MANAGE_ROLES.includes(req.user.role) && String(s.createdBy) !== String(req.user._id)) return fail(res, 403, 'Only the person who made this link or a manager can revoke it.');
    if (!s.revokedAt) {
      s.revokedAt = new Date();
      s.revokedBy = req.user._id;
      await s.save();
      await logAudit({ entityType: 'ShareLink', entityId: s._id, entityNumber: s.docNumber, action: 'UPDATE', reason: `Revoked share link for ${s.docType} ${s.docNumber}`, performedBy: req.user._id });
    }
    res.json({ success: true, data: dto(s.toObject()) });
  } catch (e) { next(e); }
}

// GET /api/shares/public/:token   NO LOGIN. The PDF, in the language chosen when the link was made.
async function open(req, res, next) {
  try {
    const token = String(req.params.token || '');
    const s = token.length >= 20 && token.length <= 100 ? await ShareLink.findOne({ tokenHash: hash(token) }) : null;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    if (!s) return fail(res, 404, 'This link does not exist.');
    if (s.revokedAt) return fail(res, 410, 'This link was cancelled.');
    if (s.expiresAt <= new Date()) return fail(res, 410, 'This link has expired.');
    const creator = await User.findById(s.createdBy).lean();
    const t = TYPES[s.docType];
    if (!creator || creator.isActive === false || !t || (t.roles && !t.roles.includes(creator.role))) return fail(res, 410, 'This link is no longer available.');
    s.openCount += 1;
    s.lastOpenedAt = new Date();
    await s.save();
    const fake = { params: { id: String(s.docId) }, query: { format: 'pdf', lang: s.lang, inline: '1' }, headers: {}, user: creator, body: {} };
    return await t.print()(fake, res, next);
  } catch (e) { return next(e); }
}

module.exports = { create, list, revoke, open, mintShareUrl, TYPES };
