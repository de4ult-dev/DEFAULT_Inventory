const mongoose = require('mongoose');
const { handleMessage, examplesFor, intentAllows } = require('./chat.service');
const { assertChatUser } = require('./chat.access');
const ChatConversation = require('./chatConversation');
const { assertAiAccess, newPromptId, auditAiCall } = require('../../shared/utils/aiAccess');

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const validId = (id) => mongoose.Types.ObjectId.isValid(id);
const langOf = (v) => (String(v || '').toLowerCase() === 'ar' ? 'ar' : 'en');

// A saved answer is shown only while the reader's role could still ask for it: a conversation kept from a
// manager's day is not a way for a viewer to read the same numbers.
function visibleMessages(c, role) {
  const out = [];
  for (const m of c.messages || []) {
    if (m.role === 'assistant' && m.intent && !intentAllows(m.intent, role)) {
      // drop the answer and the question it answered
      if (out.length && out[out.length - 1].role === 'user') out.pop();
      continue;
    }
    out.push({ role: m.role, text: m.text, intent: m.intent || null, at: m.at });
  }
  return out;
}

function toDto(c, role) {
  const messages = visibleMessages(c, role);
  return {
    id: String(c._id),
    title: c.title || (messages.length ? messages[0].text : ''),
    lastAt: c.lastAt || c.updatedAt,
    messageCount: messages.length,
    messages,
  };
}

async function ask(req, res, next) {
    try {
        // Company staff only, then the per-user switch.
        assertChatUser(req.user);
        assertAiAccess(req.user, 'READ');
        const message = String((req.body && req.body.message) || '').trim();
        if (!message) {
            return res.status(400).json({ success: false, message: 'message is required' });
        }
        if (message.length > 300) {
            return res.status(400).json({ success: false, message: 'message is too long' });
        }

        // role and tenant come from the token (req.user) only, never from the body
        const tenant = {
            userId: req.user._id,
            role: req.user.role,
            companyId: req.user.companyId,
            customerId: req.user.customerId,
            // the stored user, so the blocked warehouses are read from the account and never from the body
            user: req.user,
        };

        const result = await handleMessage(message, tenant);
        const promptId = newPromptId();
        await auditAiCall({ user: req.user, channel: 'CHAT', promptId, intent: result.intent || null, mode: 'READ' });

        // The conversation is saved for its owner only: the question and the answer, in order.
        let conversationId = req.body && req.body.conversationId ? String(req.body.conversationId) : null;
        let conversation = null;
        if (conversationId) {
            if (!validId(conversationId)) return fail(res, 400, 'Invalid conversationId.');
            conversation = await ChatConversation.findOne({ _id: conversationId, userId: req.user._id });
            if (!conversation) return fail(res, 404, 'Conversation not found.');
        } else {
            conversation = new ChatConversation({ userId: req.user._id, title: message.slice(0, 120) });
        }
        conversation.messages.push({ role: 'user', text: message, at: new Date() });
        conversation.messages.push({ role: 'assistant', text: String(result.reply || ''), intent: result.intent || null, promptId, at: new Date() });
        conversation.lastAt = new Date();
        await conversation.save();

        return res.json({ success: true, promptId, conversationId: String(conversation._id), ...result });
    } catch (err) {
        if (err && err.statusCode === 403) return res.status(403).json({ success: false, message: err.message });
        return next(err);
    }
}

// GET /api/chat/conversations  (the saved conversations of the signed-in user, newest first)
async function conversations(req, res, next) {
    try {
        assertChatUser(req.user);
        assertAiAccess(req.user, 'READ');
        const rows = await ChatConversation.find({ userId: req.user._id }).sort({ lastAt: -1 }).limit(50).lean();
        const data = rows.map((c) => toDto(c, req.user.role));
        res.json({ success: true, total: data.length, data });
    } catch (err) {
        if (err && err.statusCode === 403) return fail(res, 403, err.message);
        return next(err);
    }
}

// GET /api/chat/conversations/:id  (only the owner's own conversation)
async function conversationOne(req, res, next) {
    try {
        assertChatUser(req.user);
        assertAiAccess(req.user, 'READ');
        if (!validId(req.params.id)) return fail(res, 400, 'Invalid conversation id.');
        const c = await ChatConversation.findOne({ _id: req.params.id, userId: req.user._id }).lean();
        if (!c) return fail(res, 404, 'Conversation not found.');
        res.json({ success: true, data: toDto(c, req.user.role) });
    } catch (err) {
        if (err && err.statusCode === 403) return fail(res, 403, err.message);
        return next(err);
    }
}

// DELETE /api/chat/conversations/:id  (only the owner's own conversation)
async function conversationRemove(req, res, next) {
    try {
        assertChatUser(req.user);
        assertAiAccess(req.user, 'READ');
        if (!validId(req.params.id)) return fail(res, 400, 'Invalid conversation id.');
        const c = await ChatConversation.findOneAndDelete({ _id: req.params.id, userId: req.user._id });
        if (!c) return fail(res, 404, 'Conversation not found.');
        res.json({ success: true, deleted: String(c._id) });
    } catch (err) {
        if (err && err.statusCode === 403) return fail(res, 403, err.message);
        return next(err);
    }
}

// GET /api/chat/suggestions?lang=ar|en  (the questions this role may actually ask)
async function suggestions(req, res, next) {
    try {
        assertChatUser(req.user);
        assertAiAccess(req.user, 'READ');
        const lang = langOf(req.query.lang);
        res.json({ success: true, lang, data: examplesFor(req.user.role, lang) });
    } catch (err) {
        if (err && err.statusCode === 403) return fail(res, 403, err.message);
        return next(err);
    }
}

module.exports = { ask, conversations, conversationOne, conversationRemove, suggestions };
