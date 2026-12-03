// scripts/grant-ai-read.js
// AI access is off (NONE) for everyone by default. Run this once to switch the assistant on (READ) for every
// ACTIVE user who is still on NONE, so the chat keeps working for the people who had it before.
// Usage: node scripts/grant-ai-read.js          (shows how many it would change)
//        node scripts/grant-ai-read.js --apply  (does it)
require('dotenv').config();
const mongoose = require('mongoose');
const User = require('../src/modules/users/user');

async function main() {
  await mongoose.connect(process.env.MONGO_URI);
  const filter = { isActive: true, $or: [{ aiAccess: 'NONE' }, { aiAccess: { $exists: false } }] };
  const n = await User.countDocuments(filter);
  if (!process.argv.includes('--apply')) {
    console.log(`${n} active user(s) would be set to READ. Run again with --apply to do it.`);
  } else {
    const r = await User.updateMany(filter, { $set: { aiAccess: 'READ' } });
    console.log(`Set ${r.modifiedCount} user(s) to READ.`);
  }
  await mongoose.disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
