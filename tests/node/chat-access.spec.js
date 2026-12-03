// Who may use DEFAULT AI, and what an answer may show. Company staff only, each answer within what the asker's
// role may read, and stock answers narrowed to the warehouses the account may see. A saved conversation is read
// back under the reader's role today, not the role that asked.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const User = require('../../src/modules/users/user');
const WarehouseStock = require('../../src/modules/warehouses/warehouseStock');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');
const { STAFF_ROLES } = require('../../src/modules/chat/chat.access');
const { STAFF: INTENT_STAFF } = require('../../src/modules/chat/chat.intents');

let admin, viewer, sales, acc, wh, whUser, product, box;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  ({ token: viewer } = await makeUser('VIEWER'));
  ({ token: sales } = await makeUser('SALES'));
  ({ token: acc } = await makeUser('ACCOUNTANT'));
  ({ token: wh, user: whUser } = await makeUser('WAREHOUSE'));
  // the assistant is off by default: switch it on for every account in this file
  await User.updateMany({}, { $set: { aiAccess: 'READ' } });
  product = await seed.product(admin, { name: 'Access Monitor', sku: 'ACC-MON', currency: 'USD', openingStock: 15 });
  box = await Cashbox.create({ name: 'Access box', currency: 'USD', balance: 500 });
});
after(disconnect);

describe('DEFAULT AI: staff only', () => {
  it('a role that is not staff gets nothing, even with the switch on', async () => {
    const controller = await makeUser('CONTROLLER');
    await User.updateOne({ _id: controller.user._id }, { aiAccess: 'READ' });
    assert.equal((await api(controller.token).post('/api/chat').send({ message: 'hello' })).status, 403);
    assert.equal((await api(controller.token).get('/api/chat/suggestions')).status, 403);
    assert.equal((await api(controller.token).get('/api/chat/conversations')).status, 403);
  });

  it('the staff list is the one the questions use, and a role outside it is refused', async () => {
    // A customer is data in this system, not a sign-in, so the staff roles are the whole gate.
    assert.deepEqual([...STAFF_ROLES].sort(), [...INTENT_STAFF].sort());
    const controller = await makeUser('CONTROLLER');
    await User.updateOne({ _id: controller.user._id }, { aiAccess: 'READ' });
    const r = await api(controller.token).post('/api/chat').send({ message: 'low stock' });
    assert.equal(r.status, 403, JSON.stringify(r.body));
  });

  it('an account whose AI module was taken away is refused, even with the switch on', async () => {
    const s2 = await makeUser('SALES');
    await User.updateOne({ _id: s2.user._id }, { aiAccess: 'READ', modulePermissions: { ai: 'NONE' } });
    const r = await api(s2.token).post('/api/chat').send({ message: 'low stock' });
    assert.equal(r.status, 403, JSON.stringify(r.body));
  });
});

describe('DEFAULT AI: each answer stays inside the role', () => {
  it('a viewer is refused the finance questions and answered the stock ones', async () => {
    const finance = await api(viewer).post('/api/chat').send({ message: 'cashbox balance' });
    assert.equal(finance.status, 200);
    assert.match(finance.body.reply, /not available for your account/i);
    assert.ok(!/Access box/.test(finance.body.reply), 'no cashbox name leaked to a viewer');
    const stock = await api(viewer).post('/api/chat').send({ message: 'stock of ACC-MON' });
    assert.match(stock.body.reply, /Access Monitor/);
  });

  it('sales is refused the finance questions too, the accountant is not', async () => {
    assert.match((await api(sales).post('/api/chat').send({ message: 'cashbox balance' })).body.reply, /not available for your account/i);
    const a = await api(acc).post('/api/chat').send({ message: 'cashbox balance' });
    assert.equal(a.status, 200);
    assert.ok(!/not available for your account/i.test(a.body.reply));
    assert.match(a.body.reply, /Access box/);
  });

  it('the suggestions a viewer sees are only the ones a viewer may ask', async () => {
    const list = (await api(viewer).get('/api/chat/suggestions')).body.data;
    assert.ok(list.length > 0);
    const finance = (await api(acc).get('/api/chat/suggestions')).body.data;
    assert.notDeepEqual(list, finance);
  });
});

describe('DEFAULT AI: warehouse blocking narrows a stock answer', () => {
  it('a blocked warehouse is not counted, the same as the warehouse endpoints', async () => {
    const b = (await api(admin).post('/api/warehouses').send({ name: 'Hidden warehouse' })).body.data;
    await WarehouseStock.create({ warehouseId: b.id || b._id, productId: product.id, available: 5 });
    const total = await api(admin).post('/api/chat').send({ message: 'stock of ACC-MON' });
    assert.match(total.body.reply, /good 15/, total.body.reply);
    await User.updateOne({ _id: whUser._id }, { blockedWarehouseIds: [b.id || b._id] });
    const blocked = await api(wh).post('/api/chat').send({ message: 'stock of ACC-MON' });
    assert.equal(blocked.status, 200);
    assert.match(blocked.body.reply, /good 10/, blocked.body.reply);
    // the low stock list follows the same rule
    const low = await api(wh).post('/api/chat').send({ message: 'low stock' });
    assert.ok(!/ACC-MON/.test(low.body.reply), 'a product whose visible stock is 10 is not low');
    await User.updateOne({ _id: whUser._id }, { blockedWarehouseIds: [] });
    const back = await api(wh).post('/api/chat').send({ message: 'stock of ACC-MON' });
    assert.match(back.body.reply, /good 15/);
  });
});

describe('DEFAULT AI: a saved conversation is read under today\'s role', () => {
  it('an answer the role may no longer ask disappears, and comes back with the role', async () => {
    const mgr = await makeUser('MANAGER');
    await User.updateOne({ _id: mgr.user._id }, { aiAccess: 'READ' });
    const asked = await api(mgr.token).post('/api/chat').send({ message: 'cashbox balance' });
    assert.equal(asked.status, 200);
    assert.match(asked.body.reply, /Access box/);
    const id = asked.body.conversationId;
    assert.equal((await api(mgr.token).get(`/api/chat/conversations/${id}`)).body.data.messageCount, 2);

    await User.updateOne({ _id: mgr.user._id }, { role: 'VIEWER' });
    const asViewer = (await api(mgr.token).get(`/api/chat/conversations/${id}`)).body.data;
    assert.equal(asViewer.messageCount, 0, JSON.stringify(asViewer.messages));
    assert.ok(!JSON.stringify(asViewer).includes('Access box'), 'the cashbox never shows to a viewer');
    const list = (await api(mgr.token).get('/api/chat/conversations')).body.data.find((c) => c.id === id);
    assert.equal(list.messageCount, 0);

    await User.updateOne({ _id: mgr.user._id }, { role: 'MANAGER' });
    const again = (await api(mgr.token).get(`/api/chat/conversations/${id}`)).body.data;
    assert.equal(again.messageCount, 2);
    assert.match(again.messages[1].text, /Access box/);
  });
});
