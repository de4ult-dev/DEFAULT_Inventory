const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');

let admin, acc, sales, wh, viewer, cust, prod, boxUsd, boxKz, invB;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  acc = (await makeUser('ACCOUNTANT')).token;
  sales = (await makeUser('SALES')).token;
  wh = (await makeUser('WAREHOUSE')).token;
  viewer = (await makeUser('VIEWER')).token;
  cust = await seed.customer(admin, { type: 'CREDIT' });
  await seed.supplier(admin);
  prod = await seed.product(admin, { openingStock: 50, cost: 2, prices: { cash: 5, credit: 6, wholesale: 4 } });
  boxUsd = await Cashbox.create({ name: 'USD box', currency: 'USD', balance: 0 });
  boxKz = await Cashbox.create({ name: 'Kz box', currency: 'Kz', balance: 5000 });

  const pay = (amount) => [{ cashboxId: String(boxUsd._id), amount }];
  const ok = (r) => { if (r.status >= 300) throw new Error(JSON.stringify(r.body)); return r.body.data; };
  // A: walk-in cash 10, paid
  ok(await api(sales).post('/api/invoices').send({ items: [{ productId: prod.id, quantity: 2 }], payments: pay(10) }));
  // B: credit 30 for the customer, then 2 come back (12)
  invB = ok(await api(sales).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 5 }] }));
  ok(await api(sales).post('/api/returns').send({ invoiceId: invB.id, items: [{ productId: prod.id, quantity: 2 }] }));
  // C: walk-in 5, cancelled
  const c = ok(await api(sales).post('/api/invoices').send({ items: [{ productId: prod.id, quantity: 1 }], payments: pay(5) }));
  ok(await api(admin).post(`/api/invoices/${c.id}/cancel`).send({}));
  // collection of 10 on the customer's balance
  ok(await api(acc).post('/api/collections').send({ customerId: cust.id, cashboxId: String(boxUsd._id), amount: 10 }));
  // expenses: 1500 Kz rent, 1 USD office
  ok(await api(admin).post('/api/expenses').send({ category: 'RENT', amount: 1500, currency: 'Kz', cashboxId: String(boxKz._id) }));
  ok(await api(admin).post('/api/expenses').send({ category: 'OFFICE', amount: 1, currency: 'USD', cashboxId: String(boxUsd._id) }));
});
after(disconnect);

const get = (t, url) => api(t).get(url);

describe('reports: access', () => {
  it('login and roles', async () => {
    assert.equal((await api().get('/api/reports/sales')).status, 401);
    assert.equal((await get(sales, '/api/reports/sales')).status, 403);
    assert.equal((await get(wh, '/api/reports/expenses')).status, 403);
    for (const u of ['sales', 'expenses', 'collections', 'party-balances', 'inventory-valuation']) {
      assert.equal((await get(viewer, `/api/reports/${u}`)).status, 200, u);
    }
  });
});

describe('reports: sales (net of returns)', () => {
  it('summary per currency, cancelled left out', async () => {
    const r = await get(acc, '/api/reports/sales');
    assert.equal(r.body.count, 2);
    assert.deepEqual(r.body.summary.total, { usd: 28, kz: 0 });
    // The 10 collection settled the customer's invoice, so it counts as collected on the report.
    assert.deepEqual(r.body.summary.collected, { usd: 20, kz: 0 });
    assert.deepEqual(r.body.summary.open, { usd: 8, kz: 0 });
    assert.deepEqual(r.body.summary.grossTotal, { usd: 40, kz: 0 });
    assert.deepEqual(r.body.summary.returned, { usd: 12, kz: 0 });
  });
  it('filters', async () => {
    // The collection left that invoice partly paid, so nothing is fully unpaid any more.
    assert.equal((await get(acc, '/api/reports/sales?status=unpaid')).body.count, 0);
    assert.equal((await get(acc, '/api/reports/sales?status=partial')).body.count, 1);
    assert.equal((await get(acc, '/api/reports/sales?status=cancelled')).body.count, 1);
    assert.equal((await get(acc, `/api/reports/sales?customerId=${cust.id}`)).body.count, 1);
    assert.equal((await get(acc, '/api/reports/sales?to=2000-01-01')).body.count, 0);
    const today = new Date().toISOString().slice(0, 10);
    assert.equal((await get(acc, `/api/reports/sales?from=${today}&to=${today}`)).body.count, 2);
  });
  it('bad input', async () => {
    assert.equal((await get(acc, '/api/reports/sales?from=nope')).status, 400);
    assert.equal((await get(acc, '/api/reports/sales?customerId=x')).status, 400);
    assert.equal((await get(acc, '/api/reports/sales?from=2030-01-02&to=2030-01-01')).status, 400);
  });
});

describe('reports: expenses, collections, balances, stock', () => {
  it('expenses by category, currencies apart', async () => {
    const r = await get(acc, '/api/reports/expenses');
    assert.equal(r.body.count, 2);
    assert.deepEqual(r.body.summary, { usd: 1, kz: 1500 });
    assert.deepEqual(r.body.byCategory.RENT, { count: 1, usd: 0, kz: 1500 });
    assert.equal((await get(acc, '/api/reports/expenses?category=office')).body.count, 1);
    assert.equal((await get(acc, '/api/reports/expenses?cashboxId=x')).status, 400);
  });
  it('collections', async () => {
    const r = await get(acc, '/api/reports/collections');
    assert.equal(r.body.count, 1);
    assert.deepEqual(r.body.summary.cashboxReceived, { usd: 10, kz: 0 });
    assert.deepEqual(r.body.summary.debtSettled, { usd: 10, kz: 0 });
    assert.equal(r.body.data[0].currency, 'USD');
  });
  it('party balances', async () => {
    const r = await get(acc, '/api/reports/party-balances');
    // 30 sold - 12 returned - 10 collected
    assert.deepEqual(r.body.summary.customersOweUs, { usd: 8, kz: 0 });
    assert.deepEqual(r.body.summary.weOweSuppliers, { usd: 0, kz: 0 });
    assert.equal(r.body.customers.length, 1);
    assert.equal(r.body.suppliers.length, 1);
    const open = await get(acc, '/api/reports/party-balances?onlyOpen=true');
    assert.equal(open.body.customers.length, 1);
    assert.equal(open.body.suppliers.length, 0);
  });
  it('inventory valuation', async () => {
    // 50 - 2 - 5 + 2 - 1 + 1 = 45 in stock at cost 2
    const r = await get(acc, '/api/reports/inventory-valuation');
    assert.equal(r.body.data.productsCount, 1);
    assert.deepEqual(r.body.data.available, { usd: 90, kz: 0 });
  });
});
