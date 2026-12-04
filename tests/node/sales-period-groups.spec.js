const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin, product, cashCustomer, wholesaleCustomer, oct, nov;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  product = await seed.product(admin, { openingStock: 100, cost: 2, prices: { cash: 10, credit: 10, wholesale: 8 } });
  cashCustomer = (await api(admin).post('/api/customers').send({ name: 'Period Cash', phone: '0900000701', city: 'Minya', type: 'CASH' })).body.data;
  wholesaleCustomer = (await api(admin).post('/api/customers').send({ name: 'Period Wholesale', phone: '0900000702', city: 'Minya', type: 'WHOLESALE' })).body.data;
  oct = await api(admin).post('/api/invoices').send({ customerId: cashCustomer.id, type: 'CREDIT', date: '2026-10-12', items: [{ productId: product.id, quantity: 2 }] });
  assert.equal(oct.status, 201, JSON.stringify(oct.body));
  nov = await api(admin).post('/api/invoices').send({ customerId: wholesaleCustomer.id, type: 'CREDIT', date: '2026-11-05', items: [{ productId: product.id, quantity: 3 }] });
  assert.equal(nov.status, 201, JSON.stringify(nov.body));
  const ret = await api(admin).post('/api/returns').send({ invoiceId: oct.body.data.id, items: [{ productId: product.id, quantity: 1 }], reason: 'period test' });
  assert.equal(ret.status, 201, JSON.stringify(ret.body));
});
after(disconnect);

const sales = (q) => api(admin).get(`/api/reports/sales?${q}`);

describe('sales by period', () => {
  it('groups by month, oldest first, with invoices, sales and returns per currency', async () => {
    const r = await sales('groupBy=month&from=2026-10-01&to=2026-11-30');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.groupBy, 'month');
    assert.deepEqual(r.body.groups.map((g) => g.key), ['2026-10', '2026-11']);
    const october = r.body.groups[0];
    assert.equal(october.invoices, 1);
    assert.equal(october.salesUsd, 20);
    assert.equal(october.salesKz, 0);
    assert.equal(october.returnsUsd, 10, 'the returned unit at its invoice price');
    assert.equal(october.totalUsd, 10, 'sales less returns');
    const november = r.body.groups[1];
    assert.equal(november.invoices, 1);
    assert.equal(november.salesUsd, 24, 'wholesale price 8 x 3');
    assert.equal(november.returnsUsd, 0);
    assert.equal(r.body.groupsTotal.invoices, 2);
    assert.equal(r.body.groupsTotal.salesUsd, 44);
    assert.equal(r.body.groupsTotal.returnsUsd, 10);
    assert.equal(r.body.summary.invoices, 2, 'the Invoices card');
  });

  it('groups by day when asked', async () => {
    const r = await sales('groupBy=day&from=2026-10-01&to=2026-11-30');
    assert.equal(r.body.groupBy, 'day');
    assert.deepEqual(r.body.groups.map((g) => g.key), ['2026-10-12', '2026-11-05']);
    assert.equal(r.body.groups[0].salesUsd, 20);
  });

  it('narrows to one customer type', async () => {
    const r = await sales('groupBy=month&from=2026-10-01&to=2026-11-30&customerType=WHOLESALE');
    assert.deepEqual(r.body.groups.map((g) => g.key), ['2026-11']);
    assert.equal(r.body.groups[0].salesUsd, 24);
    assert.equal(r.body.groupsTotal.salesUsd, 24);
  });

  it('keeps the two currencies apart in the groups', async () => {
    const kzCustomer = (await api(admin).post('/api/customers').send({ name: 'Period Kz', phone: '0900000703', city: 'Minya', type: 'CASH' })).body.data;
    const kzProduct = await seed.product(admin, { currency: 'Kz', openingStock: 10, cost: 100, prices: { cash: 1000, credit: 1000, wholesale: 1000 } });
    const kzInv = await api(admin).post('/api/invoices').send({ customerId: kzCustomer.id, type: 'CREDIT', date: '2026-10-20', items: [{ productId: kzProduct.id, quantity: 2 }] });
    assert.equal(kzInv.status, 201, JSON.stringify(kzInv.body));
    const r = await sales('groupBy=month&from=2026-10-01&to=2026-11-30');
    const october = r.body.groups.find((g) => g.key === '2026-10');
    assert.equal(october.salesKz, 2000, 'Kz sales stay in Kz');
    assert.equal(october.salesUsd, 20, 'USD sales stay in USD');
    assert.equal(october.totalKz, 2000);
  });
});
