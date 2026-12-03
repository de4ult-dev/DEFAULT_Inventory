const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');

let admin, cust, cashCust, prod, box;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  cust = await seed.customer(admin, { name: 'Credit One', type: 'CREDIT' });
  cashCust = await seed.customer(admin, { name: 'Cash One', type: 'CASH' });
  prod = await seed.product(admin, { openingStock: 20, prices: { cash: 10, credit: 10, wholesale: 10 } });
  box = await Cashbox.create({ name: 'Parties USD box', currency: 'USD', balance: 0 });
  const inv = await api(admin).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 3 }] });
  assert.equal(inv.status, 201, JSON.stringify(inv.body));
});
after(disconnect);

describe('customers list and summary', () => {
  it('filters by type', async () => {
    const r = await api(admin).get('/api/customers?type=CASH');
    assert.equal(r.status, 200);
    assert.ok(r.body.data.every((c) => c.type === 'CASH'));
    assert.ok(r.body.data.some((c) => c.name === 'Cash One'));
    assert.ok(!r.body.data.some((c) => c.name === 'Credit One'));
  });

  it('carries last activity from the newest document', async () => {
    const r = await api(admin).get('/api/customers?search=Credit One');
    const row = r.body.data.find((c) => c.name === 'Credit One');
    assert.ok(row.lastActivity, 'the invoice gives the customer a last activity');
    assert.match(row.lastActivity, /^\d{4}-\d{2}-\d{2}$/);
  });

  it('sums the debts per currency', async () => {
    const r = await api(admin).get('/api/customers/summary');
    assert.equal(r.status, 200);
    assert.ok(r.body.data.count >= 2);
    assert.equal(r.body.data.debtUsd, 30, '3 x 10 on credit');
    assert.equal(r.body.data.debtKz, 0, 'nothing invented in Kz');
  });
});

describe('suppliers list and summary', () => {
  it('sums supplier debts per currency and reports a count', async () => {
    const sup = await seed.supplier(admin, { type: 'LOCAL' });
    const r = await api(admin).get('/api/suppliers/summary');
    assert.equal(r.status, 200);
    assert.ok(r.body.data.count >= 1);
    assert.equal(typeof r.body.data.debtUsd, 'number');
    assert.equal(typeof r.body.data.debtKz, 'number');
    const list = await api(admin).get('/api/suppliers');
    const row = list.body.data.find((s) => s.id === sup.id);
    assert.ok('lastActivity' in row, 'the list carries the last activity field');
  });
});
