const { handleMessage } = require('./chat.service');
const { assertAiAccess, newPromptId, auditAiCall } = require('../../shared/utils/aiAccess');

async function ask(req, res, next) {
    try {
        // The assistant only answers users an admin has switched it on for.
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
        };

        const result = await handleMessage(message, tenant);
        const promptId = newPromptId();
        await auditAiCall({ user: req.user, channel: 'CHAT', promptId, intent: result.intent || null, mode: 'READ' });
        return res.json({ success: true, promptId, ...result });
    } catch (err) {
        if (err && err.statusCode === 403) return res.status(403).json({ success: false, message: err.message });
        return next(err);
    }
}

module.exports = { ask };
