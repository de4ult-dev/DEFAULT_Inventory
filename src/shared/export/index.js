const { getSettings } = require('../../modules/settings/settings.service');
const { pickLang, t } = require('./labels');
const { renderPdf } = require('./pdf');
const { renderXlsx } = require('./xlsx');

const fail = (res, code, message) => res.status(code).json({ success: false, message });

async function companyHeader() {
  const s = await getSettings();
  const c = (s && s.company) || {};
  return {
    company: { name: c.name || '', legalName: c.legalName || '', phone: c.phone || '', email: c.email || '', address: c.address || '', city: c.city || '', country: c.country || '', taxId: c.taxId || '' },
    footer: (s && s.invoiceFooter) || '',
  };
}

const safeName = (s) => String(s || 'document').replace(/[^\w.-]+/g, '_').slice(0, 60);

/**
 * Sends a document as PDF or Excel. `buildSpec(lang, labelsFn)` returns the spec (see pdf.js).
 * ?format=pdf|xlsx (default pdf), ?lang=ar|en or Accept-Language. The caller has already checked permission.
 */
async function sendExport(req, res, buildSpec) {
  const format = String(req.query.format || 'pdf').toLowerCase();
  if (!['pdf', 'xlsx'].includes(format)) return fail(res, 400, 'format must be pdf or xlsx.');
  const lang = pickLang(req);
  const head = await companyHeader();
  const spec = await buildSpec(lang, (k) => t(lang, k));
  if (!spec) return fail(res, 404, 'Nothing to export.');
  const full = { company: head.company, footer: head.footer, ...spec };
  const file = safeName(`${spec.fileName || spec.title}-${spec.number || ''}`.replace(/-$/, ''));
  if (format === 'xlsx') {
    const buf = await renderXlsx(full, lang);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${file}.xlsx"`);
    return res.send(buf);
  }
  const buf = await renderPdf(full, lang);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${req.query.inline === '1' ? 'inline' : 'attachment'}; filename="${file}.pdf"`);
  res.setHeader('Content-Language', lang);
  return res.send(buf);
}

module.exports = { sendExport };
