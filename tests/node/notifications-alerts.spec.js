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

    // Only what this test made is checked: a dev database may hold other customers and invoices,
    // and those raise their own notifications that are none of this test's business.
    const cl = await mine(sales, '?type=CREDIT_LIMIT_REACHED');
    assert.equal(cl.data.filter((n) => n.entityId === cust.id).length, 1, JSON.stringify(cl));
    assert.equal((await mine(wh, '?type=CREDIT_LIMIT_REACHED')).total, 0);

    const od = await mine(acc, '?type=COLLECTION_OVERDUE');
    assert.equal(od.data.filter((n) => n.entityId === overdueInv.id).length, 1, JSON.stringify(od));
    assert.equal((await mine(sales, '?type=COLLECTION_OVERDUE')).total, 0);
  });
  it('a second refresh creates nothing new', async () => {
    const r = await api(mgr).post('/api/notifications/refresh');
    assert.equal(r.status, 200);
    // Each alert has a key, so a second refresh creates nothing: not for this test's data, and not for
    // anything else already in the database either.
    assert.equal(r.body.data.created.overdue, 0, 'no invoice is notified twice');
    assert.equal(r.body.data.created.creditLimit, 0, 'no customer is notified twice on the same day');
    assert.equal((await mine(acc, '?type=COLLECTION_OVERDUE')).data.filter((n) => n.entityId === overdueInv.id).length, 1);
  });
  it('a paid invoice is no longer overdue', async () => {
    const Cashbox = require('../../src/modules/treasury/cashbox');
    const box = await Cashbox.create({ name: 'NA USD box', currency: 'USD', balance: 0 });
    const c = await api(acc).post('/api/collections').send({ customerId: cust.id, cashboxId: String(box._id), amount: 30, applyMode: 'SPECIFIC_INVOICES', allocations: [{ invoiceId: overdueInv.id, amount: 30 }] });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    const c2 = await seed.customer(admin, {});
    const r = await api(sales).post('/api/invoices').send({ customerId: c2.id, type: 'CREDIT', date: '2026-01-01', dueDate: '2026-01-10', items: [{ productId: okP.id, quantity: 1 }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const before = (await mine(acc, '?type=COLLECTION_OVERDUE')).data;
    const ref = await api(acc).post('/api/notifications/refresh');
    assert.equal(ref.status, 200);
    const after = (await mine(acc, '?type=COLLECTION_OVERDUE')).data;
    // The paid invoice raises nothing new; the new unpaid one raises one row for each of the three roles
    // (admin, manager, accountant). Any other invoice already in the database was notified before this
    // refresh, so the only new rows are the new invoice's three.
    const paidBefore = before.filter((n) => n.entityId === overdueInv.id).length;
    assert.equal(after.filter((n) => n.entityId === overdueInv.id).length, paidBefore, 'the paid invoice raises nothing new');
    assert.equal(after.filter((n) => n.entityId === r.body.data.id).length, 1, 'the new invoice is overdue once for this role');
    assert.equal(after.length, before.length + 1, 'exactly one new overdue row for this role');
    assert.equal(ref.body.data.created.overdue % 3, 0, 'one row per recipient role');
    assert.ok(ref.body.data.created.overdue >= 3, 'the new invoice raises one per role');
  });
});
