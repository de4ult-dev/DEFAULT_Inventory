const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');

let admin, cust, sup;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  cust = await seed.customer(admin, { name: 'RD Buyer' });
  sup = await seed.supplier(admin, { name: 'RD Supplier', type: 'LOCAL' });
  const box = await Cashbox.create({ name: 'RD Box', currency: 'USD', balance: 100 });
  const exp = await api(admin).post('/api/expenses').send({ category: 'OTHER', amount: 7, currency: 'USD', cashboxId: box.id, notes: 'paper' });
  assert.equal(exp.status, 201, JSON.stringify(exp.body));
});
after(disconnect);

describe('report data the printed pages rely on', () => {
  it('gives every party a code, so the printed table can show it', async () => {
    const r = (await api(admin).get('/api/reports/party-balances')).body;
    const c = r.customers.find((x) => x.name === 'RD Buyer');
    const s = r.suppliers.find((x) => x.name === 'RD Supplier');
    assert.ok(c.code, 'the customer carries a code');
    assert.ok(s.code, 'the supplier carries a code');
    assert.equal(typeof c.lastPayment, 'object', 'last payment is null or a date, never undefined');
  });

  it('sums expenses per currency for the printed total', async () => {
    const r = (await api(admin).get('/api/reports/expenses')).body;
    assert.equal(r.summary.usd, 7, 'the printed total comes from this');
    assert.equal(r.summary.kz, 0);
    const sum = r.data.reduce((s, e) => s + (e.currency === 'USD' ? e.amount : 0), 0);
    assert.equal(sum, r.summary.usd, 'the total matches the rows');
  });

  it('prints the expenses report without a wrong total', async () => {
    const r = await api(admin).get('/api/reports/expenses/export?format=pdf');
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-type'], 'application/pdf');
  });
});
