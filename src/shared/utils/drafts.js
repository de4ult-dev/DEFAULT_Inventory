// Shared handlers for "save as draft" documents (sales invoices, returns).
// A draft is stored apart from the real document: no stock effect, no balance effect and no cashbox
// effect, and no report or statement can see it. Posting runs the normal create service, so every normal
// rule and check applies at that moment.
// A module that numbers its drafts (returns do, so the list can show a draft with its number) passes
// nextNumber; the number is taken once, when the draft is saved, and the posted document keeps it.
const mongoose = require('mongoose');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');

/**
 * cfg = {
 *   Model,                       // the draft model (status: DRAFT | POSTING | POSTED | DISCARDED)
 *   label,                       // 'Invoice' or 'Return' for messages
 *   clean(body, user) -> fields  // validates and returns the stored fields; throws { statusCode, message }
 *   toDto(doc),                  // draft as the API shows it
 *   post(draft, body, user) -> { documentId, document }   // creates the real document
 *   nextNumber() -> string       // optional: number the draft when it is saved
 * }
 */
function makeDraftHandlers(cfg) {
  const { Model, label } = cfg;
  const wrap = (fn) => async (req, res, next) => {
    try { await fn(req, res); } catch (e) {
      if (e && e.statusCode && e.statusCode < 500) return fail(res, e.statusCode, e.message);
      return next(e);
    }
  };

  const list = wrap(async (req, res) => {
    const s = String(req.query.status || 'DRAFT').toUpperCase();
    const q = ['DRAFT', 'POSTED', 'DISCARDED'].includes(s) ? { status: s } : {};
    const rows = await Model.find(q).sort({ updatedAt: -1 }).lean();
    res.json({ success: true, total: rows.length, data: rows.map(cfg.toDto) });
  });

  const getOne = wrap(async (req, res) => {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid draft id.');
    const d = await Model.findById(req.params.id).lean();
    if (!d) return fail(res, 404, `${label} draft not found.`);
    res.json({ success: true, data: cfg.toDto(d) });
  });

  const create = wrap(async (req, res) => {
    const fields = await cfg.clean(req.body || {}, req.user);
    // A numbered draft takes its number here, once, and keeps it through posting.
    const number = cfg.nextNumber ? await cfg.nextNumber() : null;
    const d = await Model.create({ ...fields, ...(number ? { number } : {}), status: 'DRAFT', createdBy: req.user._id, updatedBy: req.user._id });
    res.status(201).json({ success: true, data: cfg.toDto(d.toObject()) });
  });

  const update = wrap(async (req, res) => {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid draft id.');
    const d = await Model.findById(req.params.id);
    if (!d) return fail(res, 404, `${label} draft not found.`);
    if (d.status !== 'DRAFT') return fail(res, 409, `This draft is ${d.status.toLowerCase()} and can no longer be edited.`);
    const fields = await cfg.clean(req.body || {}, req.user);
    d.set(fields);
    d.updatedBy = req.user._id;
    await d.save();
    res.json({ success: true, data: cfg.toDto(d.toObject()) });
  });

  const discard = wrap(async (req, res) => {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid draft id.');
    const d = await Model.findOneAndUpdate(
      { _id: req.params.id, status: 'DRAFT' },
      { $set: { status: 'DISCARDED', updatedBy: req.user._id } },
      { new: true }
    );
    if (!d) {
      const exists = await Model.exists({ _id: req.params.id });
      return fail(res, exists ? 409 : 404, exists ? 'Only a draft that is still open can be discarded.' : `${label} draft not found.`);
    }
    res.json({ success: true, data: cfg.toDto(d.toObject()) });
  });

  // Claim first so a double click cannot post the same draft twice; put it back if posting fails.
  const post = wrap(async (req, res) => {
    if (!validId(req.params.id)) return fail(res, 400, 'Invalid draft id.');
    const d = await Model.findOneAndUpdate({ _id: req.params.id, status: 'DRAFT' }, { $set: { status: 'POSTING' } }, { new: true });
    if (!d) {
      const exists = await Model.exists({ _id: req.params.id });
      return fail(res, exists ? 409 : 404, exists ? 'Only a draft that is still open can be posted.' : `${label} draft not found.`);
    }
    try {
      const out = await cfg.post(d, req.body || {}, req.user);
      await Model.updateOne({ _id: d._id }, { $set: { status: 'POSTED', documentId: out.documentId, postedAt: new Date(), updatedBy: req.user._id } });
      res.status(201).json({ success: true, draftId: String(d._id), data: out.document });
    } catch (e) {
      await Model.updateOne({ _id: d._id, status: 'POSTING' }, { $set: { status: 'DRAFT' } });
      throw e;
    }
  });

  return { list, getOne, create, update, discard, post };
}

const baseDto = (d) => ({
  id: String(d._id),
  status: d.status,
  documentId: d.documentId ? String(d.documentId) : null,
  postedAt: d.postedAt || null,
  createdAt: d.createdAt,
  updatedAt: d.updatedAt,
});

const httpErr = (statusCode, message) => Object.assign(new Error(message), { statusCode });

module.exports = { makeDraftHandlers, baseDto, httpErr, validId, day };
