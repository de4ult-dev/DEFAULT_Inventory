const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');
const CashMove = require('../../src/modules/treasury/cashMove');

let admin, cust, usdBox, kzBox;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  cust = await seed.customer(admin, { name: 'RC Party' });
  usdBox = await Cashbox.create({ name: 'RC USD box', currency: 'USD', balance: 100 });
  kzBox = await Cashbox.create({ name: 'RC Kz box', currency: 'Kz', balance: 5000 });
  await CashMove.create({ cashboxId: usdBox._id, direction: 'IN', amount: 40, currency: 'USD', balanceBefore: 60, balanceAfter: 100, category: 'CUSTOMER_COLLECTION', referenceType: 'CUSTOMER', description: 'collection from RC Party', date: new Date() });
  await CashMove.create({ cashboxId: kzBox._id, direction: 'OUT', amount: 1500, currency: 'Kz', balanceBefore: 6500, balanceAfter: 5000, category: 'EXPENSE', referenceType: 'EXPENSE', description: 'fuel', date: new Date() });
});
after(disconnect);

describe('reports catalog', () => {
  it('lists the eight cards with their formats', async () => {
    const r = await api(admin).get('/api/reports');
    assert.equal(r.status, 200);
    assert.equal(r.body.total, 8);
    const keys = r.body.data.map((c) => c.key);
    for (const k of ['inventory-at-cost', 'customer-debts', 'supplier-debts', 'sales-by-period', 'customer-statement', 'supplier-statement', 'cashbox-movements', 'expenses-by-category']) {
      assert.ok(keys.includes(k), `missing card ${k}`);
    }
    const stmt = r.body.data.find((c) => c.key === 'customer-statement');
    assert.ok(stmt.share, 'a statement can be shared');
    assert.ok(stmt.formats.includes('pdf') && stmt.formats.includes('excel'));
    const sales = r.body.data.find((c) => c.key === 'sales-by-period');
    assert.equal(sales.share, false, 'a plain report has no public link');
  });

  it('reports cashbox movements with the totals kept per currency', async () => {
    const r = await api(admin).get('/api/reports/cashbox-movements');
    assert.equal(r.status, 200);
    assert.equal(r.body.total, 2);
    const { openingUsd, openingKz, closingUsd, closingKz, ...flow } = r.body.totals;
    assert.deepEqual(flow, { inUsd: 40, outUsd: 0, inKz: 0, outKz: 1500 }, 'USD and Kz are never added together');
    assert.equal(typeof openingUsd, 'number', 'the period opens with a balance per currency');
    assert.equal(typeof closingKz, 'number');
    const usd = r.body.cashboxes.find((c) => c.cashboxId === String(usdBox._id));
    assert.equal(usd.inUsd, 40);
    assert.equal(usd.movements, 1);
    assert.ok(r.body.data.some((m) => m.reason === 'collection from RC Party'));
  });

  it('narrows the cashbox report by cashbox and period', async () => {
    const r = await api(admin).get(`/api/reports/cashbox-movements?cashboxId=${usdBox._id}`);
    assert.equal(r.body.total, 1);
    const future = await api(admin).get('/api/reports/cashbox-movements?from=2099-01-01');
    assert.equal(future.body.total, 0);
  });
});

describe('statement share links', () => {
  it('makes a customer statement link and opens it', async () => {
    const r = await api(admin).post('/api/shares').send({ type: 'CUSTOMER_STATEMENT', id: cust.id });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.docType, 'CUSTOMER_STATEMENT');
    assert.ok(r.body.data.docNumber, 'the link carries the party as its number');
    const open = await api(null).get(r.body.data.url.replace(/^https?:\/\/[^/]+/, ''));
    assert.equal(open.status, 200, 'the public link renders');
  });

  it('makes a supplier statement link', async () => {
    const sup = await seed.supplier(admin, { name: 'RC Supplier' });
    const r = await api(admin).post('/api/shares').send({ type: 'SUPPLIER_STATEMENT', id: sup.id });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.docType, 'SUPPLIER_STATEMENT');
  });
});
