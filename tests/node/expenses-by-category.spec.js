const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const Cashbox = require('../../src/modules/treasury/cashbox');

let admin, boxUsd, boxKz;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  boxUsd = await Cashbox.create({ name: 'Expenses USD box', currency: 'USD', balance: 10000 });
  boxKz = await Cashbox.create({ name: 'Expenses Kz box', currency: 'Kz', balance: 10000000 });
});
after(disconnect);

const expense = (body) => api(admin).post('/api/expenses').send(body);

describe('expenses by category', () => {
  it('lists one row per category with entries and both currencies', async () => {
    assert.equal((await expense({ category: 'TRANSPORT', amount: 200, currency: 'USD', cashboxId: String(boxUsd._id), notes: 'truck' })).status, 201);
    assert.equal((await expense({ category: 'TRANSPORT', amount: 1000000, currency: 'Kz', cashboxId: String(boxKz._id), notes: 'fuel' })).status, 201);
    assert.equal((await expense({ category: 'RENT', amount: 100, currency: 'USD', cashboxId: String(boxUsd._id), notes: 'shop' })).status, 201);
    const r = await api(admin).get('/api/reports/expenses');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.count, 3, 'the Expenses card');
    assert.equal(r.body.summary.usd, 300);
    assert.equal(r.body.summary.kz, 1000000);
    const transport = r.body.categories.find((c) => c.category === 'TRANSPORT');
    assert.equal(transport.entries, 2);
    assert.equal(transport.usd, 200);
    assert.equal(transport.kz, 1000000);
    const rent = r.body.categories.find((c) => c.category === 'RENT');
    assert.equal(rent.entries, 1);
    assert.equal(rent.usd, 100);
    assert.equal(rent.kz, 0, 'nothing invented in Kz');
    assert.deepEqual(r.body.categories.map((c) => c.category), ['TRANSPORT', 'RENT'], 'biggest Kz first');
  });

  it('narrows to one cashbox and one period', async () => {
    const r = await api(admin).get(`/api/reports/expenses?cashboxId=${String(boxKz._id)}`);
    assert.equal(r.body.count, 1);
    assert.equal(r.body.summary.kz, 1000000);
    assert.equal(r.body.summary.usd, 0);
    const future = await api(admin).get('/api/reports/expenses?from=2099-01-01');
    assert.equal(future.body.count, 0);
    assert.deepEqual(future.body.categories, []);
  });
});
