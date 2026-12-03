const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const AuditLog = require('../../src/shared/models/auditLog');
const { assertAiAccess, allows, level } = require('../../src/shared/utils/aiAccess');

let admin, mgr, sales, salesUser, adminUser;
before(async () => {
  await connect();
  ({ token: admin, user: adminUser } = await makeUser('SUPER_ADMIN'));
  mgr = (await makeUser('MANAGER')).token;
  ({ token: sales, user: salesUser } = await makeUser('SALES'));
});
after(disconnect);

const ask = (t, message = 'low stock') => api(t).post('/api/chat').send({ message });
const setAi = (id, aiAccess) => api(admin).patch(`/api/users/${id}`).send({ aiAccess });

describe('AI access', () => {
  it('helpers: NONE by default, READ and ACTIONS are ordered', () => {
    assert.equal(level({}), 'NONE');
    assert.equal(allows({ aiAccess: 'READ' }, 'READ'), true);
    assert.equal(allows({ aiAccess: 'READ' }, 'ACTIONS'), false);
    assert.equal(allows({ aiAccess: 'ACTIONS' }, 'READ'), true);
    assert.equal(allows({ aiAccess: 'NONE' }, 'READ'), false);
    assert.throws(() => assertAiAccess({ aiAccess: 'NONE' }, 'READ'), (e) => e.statusCode === 403);
  });
  it('a new user has NONE and the assistant answers 403', async () => {
    const u = (await api(admin).get(`/api/users/${salesUser._id}`)).body.data;
    assert.equal(u.aiAccess, 'NONE');
    const r = await ask(sales);
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.equal((await ask(admin)).status, 403, 'super admin is not exempt');
  });
  it('only a super admin can set it, and only to a valid level', async () => {
    assert.equal((await api(mgr).patch(`/api/users/${salesUser._id}`).send({ aiAccess: 'READ' })).status, 403);
    assert.equal((await setAi(salesUser._id, 'ROOT')).status, 400);
    const r = await setAi(salesUser._id, 'read');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.aiAccess, 'READ');
  });
  it('READ lets the assistant answer, with a prompt id, and writes one audit row', async () => {
    const r = await ask(sales);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.promptId, /^AI-/);
    const row = await AuditLog.findOne({ entityType: 'AiCall', entityNumber: r.body.promptId }).lean();
    assert.ok(row, 'audit row exists');
    assert.equal(row.action, 'AI_CALL');
    assert.equal(String(row.performedBy), String(salesUser._id));
    assert.equal(row.after.channel, 'CHAT');
    assert.equal(row.after.aiAccess, 'READ');
    assert.equal(JSON.stringify(row).includes('low stock'), false, 'the prompt text is not stored');
  });
  it('ACTIONS does not grant price override or anything else the role does not have', async () => {
    assert.equal((await setAi(salesUser._id, 'ACTIONS')).status, 200);
    const cust = await require('../helpers/seed').customer(admin, {});
    const prod = await require('../helpers/seed').product(admin, { openingStock: 5 });
    const r = await api(sales).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 1, unitPrice: 1 }] });
    assert.equal(r.status, 403, JSON.stringify(r.body));
  });
  it('switching it off again stops the assistant', async () => {
    assert.equal((await setAi(salesUser._id, 'NONE')).status, 200);
    assert.equal((await ask(sales)).status, 403);
    assert.equal(String(adminUser._id).length > 0, true);
  });
});
