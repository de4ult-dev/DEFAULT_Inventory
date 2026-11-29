const { handleMessage } = require('./chat.service');

async function ask(req, res, next) {
    try {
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
        return res.json({ success: true, ...result });
    } catch (err) {
        return next(err);
    }
}

module.exports = { ask };
