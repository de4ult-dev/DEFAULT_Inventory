// Helpers for HTTP tests: start/stop the test DB, make users, call the API.
const { startTestDb, stopTestDb } = require('./test-env');
const path = require('path');

// Replace the real mailer so no email is ever sent during tests.
const mailerPath = require.resolve('../../src/modules/auth/mailer');
const sent = [];
require.cache[mailerPath] = {
  id: mailerPath, filename: mailerPath, loaded: true,
  exports: { sendResetEmail: async (to, link) => { sent.push({ to, link }); return true; } },
};

// Replace the embedding model so tests never download or load an AI model.
const embedPath = require.resolve('../../src/shared/services/embedding.service');
require.cache[embedPath] = {
  id: embedPath, filename: embedPath, loaded: true,
  exports: {
    MODEL_ID: 'test', startEmbeddingModel: () => {}, loadModel: () => null, isReady: () => false,
    embedQuery: async () => null, embedPassage: async () => null, rankBySimilarity: () => [],
  },
};

const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const app = require('../../src/app');
const User = require('../../src/modules/users/user');

async function connect() {
  await startTestDb();
  mongoose.set('strictQuery', true);
  await mongoose.connect(process.env.MONGO_URI);
  await Promise.all(Object.values(mongoose.models).map((m) => m.init().catch(() => null)));
}

async function disconnect() {
  await mongoose.disconnect();
  await stopTestDb();
}

let counter = 0;
// Creates a user with the given role. Returns { user, token }.
async function makeUser(role = 'SUPER_ADMIN') {
  counter += 1;
  const username = `${role.toLowerCase()}_${counter}_${Date.now()}`;
  const user = await User.create({
    fullName: `Test ${role}`, email: `${username}@test.local`, companyName: 'Test Company',
    username, passwordHash: 'not-used', role, isActive: true,
  });
  const token = jwt.sign({ id: user._id, username, role }, process.env.JWT_SECRET, { expiresIn: '1h' });
  return { user, token };
}

// api(token).get('/api/x') etc. with the Authorization header set.
function api(token) {
  const wrap = (method) => (url) => {
    const r = request(app)[method](url);
    return token ? r.set('Authorization', `Bearer ${token}`) : r;
  };
  return { get: wrap('get'), post: wrap('post'), put: wrap('put'), patch: wrap('patch'), delete: wrap('delete') };
}

module.exports = { app, request, connect, disconnect, makeUser, api, mongoose, sentEmails: sent };
