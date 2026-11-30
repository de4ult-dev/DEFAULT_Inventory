// Test environment: fake secrets, throwaway in-memory MongoDB, safety guard.
// Require this FIRST in every test file (before requiring anything from src/).
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test_jwt_secret';
process.env.JWT_ACCESS_SECRET = 'test_jwt_secret';
process.env.JWT_REFRESH_SECRET = 'test_refresh_secret';
process.env.BCRYPT_SALT_ROUNDS = '4';
delete process.env.GMAIL_USER;
delete process.env.GMAIL_APP_PASSWORD;

const { MongoMemoryReplSet } = require('mongodb-memory-server');

let replSet = null;

// Starts the throwaway DB and points MONGO_URI at it.
async function startTestDb() {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = replSet.getUri();
  // Safety guard: never run against anything except a local throwaway DB.
  if (!/^mongodb:\/\/127\.0\.0\.1:\d+\//.test(uri)) {
    await replSet.stop();
    throw new Error('Refusing to run tests: not a local test database.');
  }
  process.env.MONGO_URI = uri;
  process.env.TEST_MONGO_URI = uri;
  return uri;
}

async function stopTestDb() {
  if (replSet) await replSet.stop();
  replSet = null;
}

module.exports = { startTestDb, stopTestDb };
