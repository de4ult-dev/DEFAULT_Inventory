const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin, mgr, acc, sales, wh, viewer, lowP, okP, cust, overdueInv;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  acc = (await makeUser('ACCOUNTANT')).token;
  sales = (await makeUser('SALES')).token;
  wh = (await makeUser('WAREHOUSE')).token;
  viewer = (await makeUser('VIEWER')).token;
  lowP = await seed.product(admin, { openingStock: 2 });
  okP = await seed.product(admin, { openingStock: 500 });
  cust = await seed.customer(admin, { type: 'CREDIT', creditLimitUsd: '30' });
  const r = await api(sales).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', date: '2026-01-01', dueDate: '2026-01-10', items: [{ productId: okP.id, quantity: 5 }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  overdueInv = r.body.data; // 30 USD on credit = the limit
});
after(disconnect);

const mine = async (t, q = '') => (await api(t).get(`/api/notifications${q}`)).body;

describe('notification alerts (refresh)', () => {
  it('only some roles may refresh', async () => {
    assert.equal((await api().post('/api/notifications/refresh')).status, 401);
    assert.equal((await api(sales).post('/api/notifications/refresh')).status, 403);
    assert.equal((await api(viewer).post('/api/notifications/refresh')).status, 403);
  });
  it('creates low stock, credit limit and overdue notifications for the right roles', async () => {
    const r = await api(acc).post('/api/notifications/refresh');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.data.created.lowStock > 0);
    assert.ok(r.body.data.created.creditLimit > 0);
    assert.ok(r.body.data.created.overdue > 0);

    const wl = await mine(wh, '?type=LOW_STOCK');
    assert.ok(wl.data.some((n) => n.entityId === lowP.id), 'warehouse sees the low product');
    assert.ok(!wl.data.some((n) => n.entityId === okP.id), 'a well stocked product is not low');
    assert.equal((await mine(acc, '?type=LOW_STOCK')).total, 0, 'accountant is not told about stock');

    const cl = await mine(sales, '?type=CREDIT_LIMIT_REACHED');
    assert.equal(cl.total, 1, JSON.stringify(cl));
    assert.equal(cl.data[0].entityId, cust.id);
    assert.equal((await mine(wh, '?type=CREDIT_LIMIT_REACHED')).total, 0);

    const od = await mine(acc, '?type=COLLECTION_OVERDUE');
    assert.equal(od.total, 1, JSON.stringify(od));
    assert.equal(od.data[0].entityId, overdueInv.id);
    assert.equal((await mine(sales, '?type=COLLECTION_OVERDUE')).total, 0);
  });
  it('a second refresh creates nothing new', async () => {
    const r = await api(mgr).post('/api/notifications/refresh');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data.created, { lowStock: 0, creditLimit: 0, overdue: 0 });
    assert.equal((await mine(acc, '?type=COLLECTION_OVERDUE')).total, 1);
  });
  it('a paid invoice is no longer overdue', async () => {
    const Cashbox = require('../../src/modules/treasury/cashbox');
    const box = await Cashbox.create({ name: 'NA USD box', currency: 'USD', balance: 0 });
    const c = await api(acc).post('/api/collections').send({ customerId: cust.id, cashboxId: String(box._id), amount: 30, applyMode: 'SPECIFIC_INVOICES', allocations: [{ invoiceId: overdueInv.id, amount: 30 }] });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    const c2 = await seed.customer(admin, {});
    const r = await api(sales).post('/api/invoices').send({ customerId: c2.id, type: 'CREDIT', date: '2026-01-01', dueDate: '2026-01-10', items: [{ productId: okP.id, quantity: 1 }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const before = (await mine(acc, '?type=COLLECTION_OVERDUE')).total;
    const ref = await api(acc).post('/api/notifications/refresh');
    assert.equal(ref.status, 200);
    // `created` counts one row per recipient (admin, manager, accountant). Only the new unpaid invoice raises one, not the paid one.
    assert.equal(ref.body.data.created.overdue, 3, 'only the new unpaid invoice');
    assert.equal((await mine(acc, '?type=COLLECTION_OVERDUE')).total, before + 1);
  });
});
