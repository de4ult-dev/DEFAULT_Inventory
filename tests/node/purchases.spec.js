const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Product = require('../../src/modules/inventory/product');
const AuditLog = require('../../src/shared/models/auditLog');

let admin, acc, wh, sales, viewer, ext, loc, pk, pu;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  acc = (await makeUser('ACCOUNTANT')).token;
  wh = (await makeUser('WAREHOUSE')).token;
  sales = (await makeUser('SALES')).token;
  viewer = (await makeUser('VIEWER')).token;
  ext = await seed.supplier(admin);
  loc = await seed.supplier(admin, { type: 'LOCAL' });
  pk = await seed.product(admin, { currency: 'Kz', cost: 0, openingStock: 0, prices: { cash: 500, credit: 600, wholesale: 400 } });
  pu = await seed.product(admin, { openingStock: 0, cost: 0 });
});
after(disconnect);

const lp = (over = {}) => ({ supplierId: loc.id, items: [{ productId: pk.id, quantity: 10, unitCost: 100 }], ...over });
const stock = async (p) => (await seed.getProduct(admin, p.id)).stock;

describe('purchases: local purchase', () => {
  let a, d;
  it('roles and validation', async () => {
    assert.equal((await api().post('/api/purchases/local').send(lp())).status, 401);
    assert.equal((await api(sales).post('/api/purchases/local').send(lp())).status, 403);
    assert.equal((await api(wh).post('/api/purchases/local').send(lp())).status, 403);
    assert.equal((await api(acc).post('/api/purchases/local').send({ items: [] })).status, 400);
    assert.equal((await api(acc).post('/api/purchases/local').send(lp({ status: 'DONE' }))).status, 400);
    assert.equal((await api(acc).post('/api/purchases/local').send(lp({ items: [{ productId: 'x', quantity: 1, unitCost: 1 }] }))).status, 400);
    assert.equal((await api(acc).post('/api/purchases/local').send(lp({ items: [] }))).status, 400);
    assert.equal((await api(acc).post('/api/purchases/local').send(lp({ supplierId: ext.id }))).status, 400);
    assert.equal(await stock(pk), 0);
  });
  it('received: stock up, supplier owes Kz, nothing in USD', async () => {
    const r = await api(acc).post('/api/purchases/local').send(lp());
    assert.equal(r.status, 201, JSON.stringify(r.body));
    a = r.body.data;
    assert.match(a.number, /^LP/);
    assert.equal(a.status, 'RECEIVED');
    assert.equal(a.currency, 'Kz');
    assert.deepEqual(a.total, { usd: 0, kz: 1000 });
    assert.equal(await stock(pk), 10);
    const s = await seed.getSupplier(admin, loc.id);
    assert.equal(s.balanceKz, 1000);
    assert.equal(s.balanceUsd, 0);
  });
  it('draft: nothing moves until it is received', async () => {
    const r = await api(acc).post('/api/purchases/local').send(lp({ status: 'DRAFT', items: [{ productId: pk.id, quantity: 5, unitCost: 120 }] }));
    assert.equal(r.status, 201);
    d = r.body.data;
    assert.equal(d.status, 'DRAFT');
    assert.equal(await stock(pk), 10);
    assert.equal((await seed.getSupplier(admin, loc.id)).balanceKz, 1000);
    assert.equal((await api(sales).post(`/api/purchases/${d.id}/receive`)).status, 403);
    const rc = await api(wh).post(`/api/purchases/${d.id}/receive`);
    assert.equal(rc.status, 200, JSON.stringify(rc.body));
    assert.equal(rc.body.data.status, 'RECEIVED');
    assert.equal(await stock(pk), 15);
    assert.equal((await seed.getSupplier(admin, loc.id)).balanceKz, 1600);
    assert.equal((await api(wh).post(`/api/purchases/${d.id}/receive`)).status, 400);
    assert.equal((await api(admin).post(`/api/purchases/${d.id}/cancel`).send({})).status, 400);
    assert.equal(await stock(pk), 15);
  });
  it('a draft can be cancelled and then cannot be received', async () => {
    const r = await api(acc).post('/api/purchases/local').send(lp({ status: 'DRAFT' }));
    const id = r.body.data.id;
    assert.equal((await api(wh).post(`/api/purchases/${id}/cancel`).send({})).status, 403);
    const c = await api(acc).post(`/api/purchases/${id}/cancel`).send({ reason: 'changed mind' });
    assert.equal(c.status, 200);
    assert.equal(c.body.data.status, 'CANCELLED');
    assert.match(c.body.data.notes, /changed mind/);
    assert.equal((await api(acc).post(`/api/purchases/${id}/receive`)).status, 400);
    assert.equal(await stock(pk), 15);
    assert.equal((await api(acc).post('/api/purchases/bad/cancel')).status, 400);
    assert.equal((await api(acc).post('/api/purchases/64b000000000000000000000/cancel')).status, 404);
  });
});

describe('purchases: list and detail', () => {
  it('lists every kind, totals per currency, filters', async () => {
    const co = await api(acc).post('/api/containers').send({ supplierId: ext.id, containerNumber: 'C-9', items: [{ productId: pu.id, quantity: 4, unitCost: 25 }] });
    assert.equal(co.status, 201, JSON.stringify(co.body));
    await api(wh).post(`/api/containers/${co.body.data.id}/receive`).send({ additionalCosts: { customs: 8, currency: 'USD' } });

    assert.equal((await api(sales).get('/api/purchases')).status, 403);
    const all = await api(viewer).get('/api/purchases');
    assert.equal(all.status, 200);
    // 2 local purchases that count (RECEIVED x2), 1 cancelled, 1 container order, 1 receipt
    assert.equal(all.body.total, 5);
    assert.deepEqual(all.body.totals, { usd: 100, kz: 1600 });
    assert.equal((await api(viewer).get('/api/purchases?type=local_purchase')).body.total, 3);
    assert.equal((await api(viewer).get('/api/purchases?type=CONTAINER_RECEIPT')).body.total, 1);
    assert.equal((await api(viewer).get('/api/purchases?status=cancelled')).body.total, 1);
    assert.equal((await api(viewer).get(`/api/purchases?supplierId=${ext.id}`)).body.total, 2);
    assert.equal((await api(viewer).get('/api/purchases?search=c-9')).body.total, 1);
    assert.equal((await api(viewer).get('/api/purchases?to=2000-01-01')).body.total, 0);
    assert.equal((await api(viewer).get('/api/purchases?type=x')).status, 400);
    assert.equal((await api(viewer).get('/api/purchases?status=x')).status, 400);
    assert.equal((await api(viewer).get('/api/purchases?supplierId=x')).status, 400);
    assert.equal((await api(viewer).get('/api/purchases?from=bad')).status, 400);

    const order = all.body.data.find((x) => x.type === 'CONTAINER_ORDER');
    const det = await api(viewer).get(`/api/purchases/${order.id}`);
    assert.equal(det.body.data.lines.length, 1);
    assert.equal(det.body.data.receipts.length, 1);
    assert.deepEqual(det.body.data.total, { usd: 100, kz: 0 });
    const rec = all.body.data.find((x) => x.type === 'CONTAINER_RECEIPT');
    const rd = await api(viewer).get(`/api/purchases/${rec.id}`);
    assert.equal(rd.body.data.parentNumber, order.number);
    assert.equal(rd.body.data.additionalCosts.customs, 8);
    assert.equal((await api(viewer).get('/api/purchases/bad')).status, 400);
    assert.equal((await api(viewer).get('/api/purchases/64b000000000000000000000')).status, 404);
  });
});

describe('purchases: damaged goods replacement', () => {
  before(async () => { await Product.updateOne({ _id: pk.id }, { $set: { 'stock.damaged': 3, cost: 10 } }); });
  it('validation and roles', async () => {
    const body = { supplierId: loc.id, productId: pk.id, quantity: 1 };
    assert.equal((await api(sales).post('/api/purchases/damaged-replacement').send(body)).status, 403);
    assert.equal((await api(wh).post('/api/purchases/damaged-replacement').send({ ...body, supplierId: 'x' })).status, 400);
    assert.equal((await api(wh).post('/api/purchases/damaged-replacement').send({ ...body, quantity: 0 })).status, 400);
    assert.equal((await api(wh).post('/api/purchases/damaged-replacement').send({ ...body, quantity: 99 })).status, 400);
    assert.equal((await api(wh).post('/api/purchases/damaged-replacement').send({ ...body, adjustSupplierBalance: true })).status, 403);
    assert.equal((await api(acc).post('/api/purchases/damaged-replacement').send({ ...body, adjustSupplierBalance: 'yes' })).status, 400);
  });
  it('one for one swap: damaged goes down, available up, supplier balance untouched', async () => {
    const before = await seed.getSupplier(admin, loc.id);
    const r = await api(wh).post('/api/purchases/damaged-replacement').send({ supplierId: loc.id, productId: pk.id, quantity: 1 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.data.stock, { available: 16, damaged: 2 });
    assert.equal((await seed.getSupplier(admin, loc.id)).balanceKz, before.balanceKz);
    assert.equal(await AuditLog.countDocuments({ action: 'REPLACE_DAMAGED' }), 1);
  });
  it('fewer units back and the finance role adjusts what we owe, in the product currency', async () => {
    const before = (await seed.getSupplier(admin, loc.id)).balanceKz;
    const r = await api(acc).post('/api/purchases/damaged-replacement').send({ supplierId: loc.id, productId: pk.id, quantity: 2, replacementQuantity: 1, adjustSupplierBalance: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.data.balanceDelta, { amount: -10, currency: 'Kz' });
    assert.equal((await seed.getSupplier(admin, loc.id)).balanceKz, before - 10);
    assert.equal(r.body.data.stock.damaged, 0);
  });
});
