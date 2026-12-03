const mongoose = require('mongoose');

// One saved DEFAULT AI conversation. A conversation belongs to the user who asked: nobody else can read it, and
// nothing in it is shared. The prompt id is kept so a message can be traced to its audit row.
const messageSchema = new mongoose.Schema(
  {
    role: { type: String, enum: ['user', 'assistant'], required: true },
    text: { type: String, required: true, trim: true },
    intent: { type: String, default: null },
    promptId: { type: String, default: null },
    at: { type: Date, default: Date.now },
  },
  { _id: false }
);

const chatConversationSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    title: { type: String, trim: true, default: '' },
    messages: { type: [messageSchema], default: [] },
    lastAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

chatConversationSchema.index({ userId: 1, lastAt: -1 });

module.exports = mongoose.model('ChatConversation', chatConversationSchema);
