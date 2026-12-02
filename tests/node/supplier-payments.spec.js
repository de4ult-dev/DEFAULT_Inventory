const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');
const CashMove = require('../../src/modules/treasury/cashMove');
const AuditLog = require('../../src/shared/models/auditLog');

let admin, mgr, acc, sales, viewer, loc, ext, boxKz, boxUsd, pk, pu;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  acc = (await makeUser('ACCOUNTANT')).token;
  sales = (await makeUser('SALES')).token;
  viewer = (await makeUser('VIEWER')).token;
  loc = await seed.supplier(admin, { type: 'LOCAL' });
  ext = await seed.supplier(admin);
  pk = await seed.product(admin, { currency: 'Kz', cost: 0, openingStock: 0 });
  pu = await seed.product(admin, { openingStock: 0, cost: 0 });
  // we owe the local supplier 1000 Kz and the external one 100 USD
  assert.equal((await api(acc).post('/api/purchases/local').send({ supplierId: loc.id, items: [{ productId: pk.id, quantity: 10, unitCost: 100 }] })).status, 201);
  assert.equal((await api(acc).post('/api/containers').send({ supplierId: ext.id, items: [{ productId: pu.id, quantity: 4, unitCost: 25 }] })).status, 201);
  boxKz = await Cashbox.create({ name: 'Kz box', currency: 'Kz', balance: 5000 });
  boxUsd = await Cashbox.create({ name: 'USD box', currency: 'USD', balance: 60 });
});
after(disconnect);

const pay = (t, body) => api(t).post('/api/supplier-payments').send(body);
const box = async (b) => (await Cashbox.findById(b._id)).balance;
const owed = async (s) => { const x = await seed.getSupplier(admin, s.id); return { usd: x.balanceUsd, kz: x.balanceKz }; };

describe('supplier payments: create', () => {
  let p1;
  it('login and roles', async () => {
    assert.equal((await api().get('/api/supplier-payments')).status, 401);
    assert.equal((await pay(sales, { supplierId: loc.id, cashboxId: String(boxKz._id), amount: 1 })).status, 403);
    assert.equal((await pay(viewer, { supplierId: loc.id, cashboxId: String(boxKz._id), amount: 1 })).status, 403);
    assert.equal((await api(sales).get('/api/supplier-payments')).status, 403);
    assert.equal((await api(viewer).get('/api/supplier-payments')).status, 200);
  });
  it('validates', async () => {
    const ok = { supplierId: loc.id, cashboxId: String(boxKz._id), amount: 100 };
    assert.equal((await pay(acc, { ...ok, supplierId: 'x' })).status, 400);
    assert.equal((await pay(acc, { ...ok, cashboxId: 'x' })).status, 400);
    assert.equal((await pay(acc, { ...ok, amount: 0 })).status, 400);
    assert.equal((await pay(acc, { ...ok, amount: -5 })).status, 400);
    assert.equal((await pay(acc, { ...ok, amount: undefined })).status, 400);
    assert.equal((await pay(acc, { ...ok, date: 'bad' })).status, 400);
    assert.equal((await pay(acc, { ...ok, date: '2099-01-01' })).status, 400);
    assert.equal((await pay(acc, { ...ok, supplierId: '64b000000000000000000000' })).status, 404);
    assert.equal((await pay(acc, { ...ok, cashboxId: '64b000000000000000000000' })).status, 404);
    assert.equal(await box(boxKz), 5000);
    assert.deepEqual(await owed(loc), { usd: 0, kz: 1000 });
  });
  it('pays in the cashbox currency: cashbox down, only that balance down', async () => {
    const r = await pay(acc, { supplierId: loc.id, cashboxId: String(boxKz._id), amount: 400, notes: 'first part' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    p1 = r.body.data;
    assert.match(p1.number, /^SPAY/);
    assert.equal(p1.currency, 'Kz');
    assert.deepEqual(p1.paid, { usd: 0, kz: 400 });
    assert.deepEqual(p1.supplierBalances, { usd: 0, kz: 600 });
    assert.equal(await box(boxKz), 4600);
    assert.deepEqual(await owed(loc), { usd: 0, kz: 600 });
    const mv = await CashMove.findOne({ referenceNumber: p1.number });
    assert.equal(mv.category, 'SUPPLIER_PAYMENT');
    assert.equal(mv.direction, 'OUT');
    assert.equal(await AuditLog.countDocuments({ entityType: 'SupplierPayment', entityId: p1.id, action: 'CREATE' }), 1);
  });
  it('a USD box cannot pay a Kz-only debt and there is no conversion; rate in the body is ignored', async () => {
    const r = await pay(acc, { supplierId: loc.id, cashboxId: String(boxUsd._id), amount: 10, exchangeRate: 900 });
    assert.equal(r.status, 400);
    assert.match(r.body.message, /no USD balance/);
    assert.equal(await box(boxUsd), 60);
    assert.deepEqual(await owed(loc), { usd: 0, kz: 600 });
  });
  it('cannot pay more than is owed, or more than the cashbox holds, or from an inactive box', async () => {
    assert.equal((await pay(acc, { supplierId: loc.id, cashboxId: String(boxKz._id), amount: 601 })).status, 400);
    assert.equal((await pay(acc, { supplierId: ext.id, cashboxId: String(boxUsd._id), amount: 101 })).status, 400);
    const small = await Cashbox.create({ name: 'Small', currency: 'USD', balance: 10 });
    assert.equal((await pay(acc, { supplierId: ext.id, cashboxId: String(small._id), amount: 50 })).status, 400);
    await Cashbox.updateOne({ _id: boxUsd._id }, { isActive: false });
    assert.equal((await pay(acc, { supplierId: ext.id, cashboxId: String(boxUsd._id), amount: 5 })).status, 400);
    await Cashbox.updateOne({ _id: boxUsd._id }, { isActive: true });
    assert.equal(await box(boxKz), 4600);
    assert.equal(await box(boxUsd), 60);
    assert.equal((await owed(ext)).usd, 100);
  });
  it('USD supplier paid from a USD box', async () => {
    const r = await pay(acc, { supplierId: ext.id, cashboxId: String(boxUsd._id), amount: 60 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.data.supplierBalances, { usd: 40, kz: 0 });
    assert.equal(await box(boxUsd), 0);
  });
  it('list, filters, per-currency totals, detail', async () => {
    const all = await api(viewer).get('/api/supplier-payments');
    assert.equal(all.body.total, 2);
    assert.deepEqual(all.body.totals, { usd: 60, kz: 400 });
    assert.equal((await api(viewer).get(`/api/supplier-payments?supplierId=${loc.id}`)).body.total, 1);
    assert.equal((await api(viewer).get(`/api/supplier-payments?cashboxId=${boxUsd._id}`)).body.total, 1);
    assert.equal((await api(viewer).get('/api/supplier-payments?status=cancelled')).body.total, 0);
    assert.equal((await api(viewer).get('/api/supplier-payments?to=2000-01-01')).body.total, 0);
    assert.equal((await api(viewer).get('/api/supplier-payments?status=x')).status, 400);
    assert.equal((await api(viewer).get('/api/supplier-payments?supplierId=x')).status, 400);
    const d = await api(viewer).get(`/api/supplier-payments/${p1.id}`);
    assert.equal(d.body.data.createdByName, 'Test ACCOUNTANT');
    assert.equal(d.body.data.supplier, loc.name);
    assert.equal((await api(viewer).get('/api/supplier-payments/bad')).status, 400);
    assert.equal((await api(viewer).get('/api/supplier-payments/64b000000000000000000000')).status, 404);
  });
  it('only SUPER_ADMIN and MANAGER cancel; money and balance go back', async () => {
    assert.equal((await api(acc).post(`/api/supplier-payments/${p1.id}/cancel`).send({})).status, 403);
    const r = await api(mgr).post(`/api/supplier-payments/${p1.id}/cancel`).send({ reason: 'wrong supplier' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'Cancelled');
    assert.equal(r.body.data.cancelReason, 'wrong supplier');
    assert.deepEqual(r.body.data.supplierBalances, { usd: 0, kz: 1000 });
    assert.equal(await box(boxKz), 5000);
    assert.equal((await api(mgr).post(`/api/supplier-payments/${p1.id}/cancel`).send({})).status, 400);
    assert.equal((await api(admin).post('/api/supplier-payments/bad/cancel').send({})).status, 400);
    assert.equal((await api(admin).post('/api/supplier-payments/64b000000000000000000000/cancel').send({})).status, 404);
    assert.deepEqual((await api(viewer).get('/api/supplier-payments')).body.totals, { usd: 60, kz: 0 });
  });
});
