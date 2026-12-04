const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin, big, small, wholesale, product;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  product = await seed.product(admin, { openingStock: 100, cost: 1, prices: { cash: 10, credit: 10, wholesale: 10 } });
  const mk = async (name, phone, type) => (await api(admin).post('/api/customers').send({ name, phone, city: 'Minya', type })).body.data;
  big = await mk('Debts Big', '0900000801', 'CREDIT');
  small = await mk('Debts Small', '0900000802', 'CASH');
  wholesale = await mk('Debts Wholesale', '0900000803', 'WHOLESALE');
  // 50 USD owed by the big one, 10 by the small one, 30 by the wholesale one
  assert.equal((await api(admin).post('/api/invoices').send({ customerId: big.id, type: 'CREDIT', items: [{ productId: product.id, quantity: 5 }] })).status, 201);
  assert.equal((await api(admin).post('/api/invoices').send({ customerId: small.id, type: 'CREDIT', items: [{ productId: product.id, quantity: 1 }] })).status, 201);
  assert.equal((await api(admin).post('/api/invoices').send({ customerId: wholesale.id, type: 'CREDIT', items: [{ productId: product.id, quantity: 3 }] })).status, 201);
});
after(disconnect);

const report = (q = '') => api(admin).get(`/api/reports/party-balances${q}`);

describe('customer debts report', () => {
  it('sorts by the biggest USD debt and carries the type', async () => {
    const r = await report('?balance=owes');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const ids = r.body.customers.map((c) => c.id);
    assert.deepEqual(ids, [big.id, wholesale.id, small.id], 'biggest debt first');
    assert.equal(r.body.customers[0].type, 'CREDIT');
    assert.equal(r.body.customers[1].type, 'WHOLESALE');
  });

  it('counts the cards over the whole filtered set', async () => {
    const r = await report('?balance=owes');
    assert.equal(r.body.summary.customersWithDebt, 3);
    assert.equal(r.body.summary.totalUsd, 90);
    assert.equal(r.body.summary.totalKz, 0);
  });

  it('filters by customer type and by currency', async () => {
    const w = await report('?balance=owes&type=WHOLESALE');
    assert.deepEqual(w.body.customers.map((c) => c.id), [wholesale.id]);
    assert.equal(w.body.summary.customersWithDebt, 1);
    assert.equal(w.body.summary.totalUsd, 30);
    const kz = await report('?balance=owes&currency=Kz');
    assert.equal(kz.body.customers.length, 0, 'nobody owes Kz here');
    const usd = await report('?balance=owes&currency=USD');
    assert.equal(usd.body.customers.length, 3);
  });

  it('pages the table without changing the cards', async () => {
    const r = await report('?balance=owes&limit=2&page=2');
    assert.equal(r.body.customers.length, 1);
    assert.equal(r.body.customers[0].id, small.id);
    assert.equal(r.body.pagination.page, 2);
    assert.equal(r.body.pagination.pages, 2);
    assert.equal(r.body.pagination.total, 3);
    assert.equal(r.body.summary.customersWithDebt, 3, 'the card counts all three');
  });

  it('shows the last payment date and the days since', async () => {
    const r = await report('?balance=owes');
    const row = r.body.customers.find((c) => c.id === big.id);
    assert.equal(row.lastPayment, null, 'nothing paid yet');
    assert.equal(row.daysSincePayment, null);
  });
});
