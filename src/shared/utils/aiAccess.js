// What the AI assistant may do for a user. It acts as the user and never above them:
// - aiAccess NONE (the default) = no AI at all
// - READ = answers only from what the user's role already lets them read
// - ACTIONS = may also prepare changes, and each change still needs the user's confirmation and the user's own permissions
// Price override and expense approval stay decided by the user's role only; aiAccess never grants them.
const crypto = require('crypto');
const { logAudit } = require('../services/audit.service');

const LEVELS = ['NONE', 'READ', 'ACTIONS'];
const level = (user) => (user && LEVELS.includes(user.aiAccess) ? user.aiAccess : 'NONE');
const allows = (user, needed) => LEVELS.indexOf(level(user)) >= LEVELS.indexOf(needed) && needed !== 'NONE';

function assertAiAccess(user, needed = 'READ') {
  if (!allows(user, needed)) {
    throw Object.assign(new Error(needed === 'ACTIONS' ? 'AI actions are not enabled for your account.' : 'AI is not enabled for your account.'), { statusCode: 403 });
  }
}

const newPromptId = () => `AI-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;

// One audit row per AI call: who, which channel, which prompt id, what it was allowed to do. The prompt text is not stored.
async function auditAiCall({ user, channel, promptId, intent = null, mode = 'READ' }) {
  try {
    await logAudit({
      entityType: 'AiCall', entityNumber: promptId, action: 'AI_CALL',
      reason: `AI ${mode} via ${channel}`, before: null,
      after: { channel, promptId, intent, mode, userRole: user.role, aiAccess: level(user) },
      performedBy: user._id,
    });
  } catch (e) {
    console.error('AI audit failed:', e && e.message);
  }
}

module.exports = { LEVELS, level, allows, assertAiAccess, newPromptId, auditAiCall };
