const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin, viewer, sales, wh, lowP, cust;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  viewer = (await makeUser('VIEWER')).token;
  sales = (await makeUser('SALES')).token;
  wh = (await makeUser('WAREHOUSE')).token;
  // AI access is off by default; these tests are about what the assistant answers, so switch it on.
  await require('../../src/modules/users/user').updateMany({}, { $set: { aiAccess: 'READ' } });
  lowP = await seed.product(admin, { name: 'Monitor', sku: 'MON-1', openingStock: 2, prices: { cash: 100, credit: 120, wholesale: 90 } });
  await seed.product(admin, { name: 'Cable', sku: 'CAB-1', openingStock: 50 });
  cust = await seed.customer(admin, { name: 'Joao Silva' });
});
after(disconnect);

const ask = (token, message) => api(token).post('/api/chat').send({ message });

describe('chatbot: input rules', () => {
  it('requires login', async () => {
    assert.equal((await api().post('/api/chat').send({ message: 'low stock' })).status, 401);
  });
  it('empty or too long messages give 400', async () => {
    assert.equal((await ask(admin, '')).status, 400);
    assert.equal((await ask(admin, '   ')).status, 400);
    assert.equal((await ask(admin, 'a'.repeat(301))).status, 400);
    assert.equal((await ask(admin, 'a'.repeat(300))).status, 200);
  });
  it('a role sent in the body is ignored (role comes from the token)', async () => {
    const r = await api(viewer).post('/api/chat').send({ message: 'customer balance Joao Silva', role: 'SUPER_ADMIN' });
    assert.equal(r.status, 200);
    assert.equal(r.body.intent, null); // VIEWER is not allowed this question
  });
});

describe('chatbot: answers from live data', () => {
  it('low stock (English) lists the low product', async () => {
    const r = await ask(admin, 'low stock');
    assert.equal(r.status, 200);
    assert.equal(r.body.intent, 'low_stock');
    assert.equal(r.body.lang, 'en');
    assert.match(r.body.reply, /Monitor/);
    assert.doesNotMatch(r.body.reply, /Cable/);
  });
  it('low stock (Arabic) answers in Arabic', async () => {
    const r = await ask(admin, 'الأصناف الناقصة');
    assert.equal(r.body.intent, 'low_stock');
    assert.equal(r.body.lang, 'ar');
    assert.match(r.body.reply, /Monitor/);
  });
  it('product price shows cash, credit and wholesale', async () => {
    const r = await ask(sales, 'price of Monitor');
    assert.equal(r.body.intent, 'product_price');
    assert.match(r.body.reply, /100/);
    assert.match(r.body.reply, /120/);
    assert.match(r.body.reply, /90/);
  });
  it('product stock shows the quantity', async () => {
    const r = await ask(wh, 'stock of Monitor');
    assert.equal(r.body.intent, 'product_stock');
    assert.match(r.body.reply, /2/);
  });
  it('the numbers follow the data: after receiving more stock the answer changes', async () => {
    const sup = await seed.supplier(admin);
    const c = (await api(admin).post('/api/containers').send({ supplierId: sup.id, items: [{ productId: lowP.id, quantity: 100, unitCost: 1 }] })).body.data;
    await api(admin).post(`/api/containers/${c.id}/receive`).send({});
    const r = await ask(admin, 'low stock');
    assert.doesNotMatch(r.body.reply, /Monitor/);
  });
});

describe('chatbot: roles and unknown questions', () => {
  it('a VIEWER cannot ask a finance/customer question', async () => {
    const r = await ask(viewer, 'customer balance Joao Silva');
    assert.equal(r.status, 200);
    assert.equal(r.body.intent, null);
    assert.match(r.body.reply, /not available/i);
  });
  it('a question the bot does not know gets example suggestions, never an error', async () => {
    const r = await ask(admin, 'tell me a joke about elephants');
    assert.equal(r.status, 200);
    assert.equal(r.body.intent, null);
    assert.ok(r.body.reply.length > 0);
  });
  it('the bot is read-only: asking it to delete changes nothing', async () => {
    await ask(admin, 'delete all customers');
    assert.equal((await api(admin).get('/api/customers')).body.total, 1);
  });
});
