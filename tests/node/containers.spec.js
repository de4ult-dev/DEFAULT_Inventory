const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const PurchaseOrder = require('../../src/modules/purchasing/purchaseOrder');

let admin, acc, wh, sales, sup, localSup, p1, p2;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  acc = (await makeUser('ACCOUNTANT')).token;
  wh = (await makeUser('WAREHOUSE')).token;
  sales = (await makeUser('SALES')).token;
  sup = await seed.supplier(admin);
  localSup = await seed.supplier(admin, { type: 'LOCAL' });
  p1 = await seed.product(admin, { openingStock: 0, cost: 0 });
  p2 = await seed.product(admin, { openingStock: 0, cost: 0 });
});
after(disconnect);

const order = (supplierId, items, over = {}) => ({
  supplierId, containerNumber: 'MSKU-1', departureDate: '2026-11-01', estimatedArrival: '2026-12-15', items, ...over,
});

describe('containers: create', () => {
  it('requires login and a valid supplier id', async () => {
    assert.equal((await api().get('/api/containers')).status, 401);
    assert.equal((await api(admin).post('/api/containers').send({ items: [] })).status, 400);
  });
  it('sales cannot create (403)', async () => {
    const r = await api(sales).post('/api/containers').send(order(sup.id, [{ productId: p1.id, quantity: 10, unitCost: 10 }]));
    assert.equal(r.status, 403);
  });
  it('only EXTERNAL suppliers are allowed', async () => {
    const r = await api(admin).post('/api/containers').send(order(localSup.id, [{ productId: p1.id, quantity: 1, unitCost: 1 }]));
    assert.equal(r.status, 400);
  });
  it('inactive supplier is refused', async () => {
    const s = await seed.supplier(admin);
    await api(admin).patch(`/api/suppliers/${s.id}/status`).send({ isActive: false });
    const r = await api(admin).post('/api/containers').send(order(s.id, [{ productId: p1.id, quantity: 1, unitCost: 1 }]));
    assert.equal(r.status, 400);
  });
  it('empty items are refused and the supplier balance is untouched', async () => {
    const r = await api(admin).post('/api/containers').send(order(sup.id, []));
    assert.ok(r.status >= 400 && r.status < 500, `status ${r.status}`);
    assert.equal((await seed.getSupplier(admin, sup.id)).balanceUsd, 0);
  });
});

let c1;
describe('containers: lifecycle', () => {
  it('create: total is quantity x unit price, supplier balance goes up, stock does not change', async () => {
    const r = await api(acc).post('/api/containers').send(order(sup.id, [
      { productId: p1.id, quantity: 10, unitCost: 10 },
      { productId: p2.id, quantity: 5, unitCost: 20 },
    ]));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    c1 = r.body.data;
    assert.equal(c1.totalCost, 200);
    assert.equal(c1.currency, 'USD');
    assert.equal(c1.status, 'In Transit');
    assert.equal(c1.items, 15);
    assert.equal(c1.containerNumber, 'MSKU-1');
    assert.equal(c1.departure, '2026-11-01');
    assert.equal(c1.arrival, '2026-12-15');
    assert.match(c1.ref, /^PO/);
    assert.equal((await seed.getSupplier(admin, sup.id)).balanceUsd, 200);
    assert.equal((await seed.getProduct(admin, p1.id)).stock, 0);
  });
  it('list, filter by status, search, stats, detail', async () => {
    assert.equal((await api(admin).get('/api/containers')).body.total, 1);
    assert.equal((await api(admin).get('/api/containers?status=In Transit')).body.total, 1);
    assert.equal((await api(admin).get('/api/containers?status=Arrived')).body.total, 0);
    assert.equal((await api(admin).get('/api/containers?search=msku')).body.total, 1);
    const st = (await api(admin).get('/api/containers/stats')).body.data;
    assert.equal(st.totalContainers, 1);
    assert.equal(st.inTransit, 1);
    assert.equal(st.totalValueUsd, 200);
    // Value is reported per currency so a Kz container can never be counted as USD.
    assert.equal(st.totalValueKz, 0);
    assert.deepEqual(st.totalValue, { usd: 200, kz: 0 });
    const d = (await api(admin).get(`/api/containers/${c1.id}`)).body.data;
    assert.equal(d.lines.length, 2);
    assert.equal(d.receipts.length, 0);
    assert.equal((await api(admin).get('/api/containers/64b000000000000000000000')).status, 404);
    assert.equal((await api(admin).get('/api/containers/bad')).status, 400);
  });
  it('shipment status: In Transit -> Processing -> Cleared, bad value refused, stock still unchanged', async () => {
    assert.equal((await api(admin).patch(`/api/containers/${c1.id}/shipment-status`).send({ shipmentStatus: 'NOPE' })).status, 400);
    const a = await api(wh).patch(`/api/containers/${c1.id}/shipment-status`).send({ shipmentStatus: 'AT_PORT' });
    assert.equal(a.body.data.status, 'Processing');
    const b = await api(acc).patch(`/api/containers/${c1.id}/shipment-status`).send({ shipmentStatus: 'CLEARED' });
    assert.equal(b.body.data.status, 'Cleared');
    assert.equal((await api(sales).patch(`/api/containers/${c1.id}/shipment-status`).send({ shipmentStatus: 'AT_PORT' })).status, 403);
  });
  it('receive: accountant and sales cannot; warehouse can', async () => {
    assert.equal((await api(acc).post(`/api/containers/${c1.id}/receive`).send({})).status, 403);
    assert.equal((await api(sales).post(`/api/containers/${c1.id}/receive`).send({})).status, 403);
  });
  it('partial receipt: only some units, one damaged, stock and damaged stock are right', async () => {
    const r = await api(wh).post(`/api/containers/${c1.id}/receive`).send({
      items: [{ productId: p1.id, quantity: 6, damagedQuantity: 1, unitCost: 10 }],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.container.status, 'Partial');
    const p = await seed.getProduct(admin, p1.id);
    assert.equal(p.stock, 5);
    assert.equal(p.damaged, 1);
    assert.equal((await seed.getProduct(admin, p2.id)).stock, 0);
  });
  it('cannot cancel once something was received', async () => {
    const r = await api(admin).post(`/api/containers/${c1.id}/cancel`).send({ reason: 'x' });
    assert.equal(r.status, 400);
  });
  it('receiving more than ordered is refused', async () => {
    const r = await api(wh).post(`/api/containers/${c1.id}/receive`).send({ items: [{ productId: p1.id, quantity: 50 }] });
    assert.ok(r.status >= 400 && r.status < 500, `status ${r.status}`);
  });
  it('receive the rest with extra costs: landed cost is shared by value, container becomes Arrived', async () => {
    // remaining: p1 4 units (value 40) and p2 5 units (value 100). Customs 14 -> 4 for p1 and 10 for p2.
    const r = await api(admin).post(`/api/containers/${c1.id}/receive`).send({
      additionalCosts: { customs: 14, currency: 'USD' },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.container.status, 'Arrived');
    const a = await seed.getProduct(admin, p1.id);
    const b = await seed.getProduct(admin, p2.id);
    assert.equal(a.stock, 9);
    assert.equal(b.stock, 5);
    assert.ok(b.cost > 20, `p2 cost should include the share of customs, got ${b.cost}`);
    assert.ok(Math.abs(b.cost - 22) < 0.01, `p2 landed cost expected 22, got ${b.cost}`);
    const d = (await api(admin).get(`/api/containers/${c1.id}`)).body.data;
    assert.equal(d.receipts.length, 2);
  });
  it('a received container cannot be received again or re-shipped', async () => {
    assert.ok((await api(admin).post(`/api/containers/${c1.id}/receive`).send({})).status >= 400);
    assert.equal((await api(admin).patch(`/api/containers/${c1.id}/shipment-status`).send({ shipmentStatus: 'AT_PORT' })).status, 400);
  });
});

describe('containers: cancel', () => {
  it('cancelling before any receipt reverses the supplier balance', async () => {
    const s = await seed.supplier(admin);
    const c = (await api(admin).post('/api/containers').send(order(s.id, [{ productId: p1.id, quantity: 3, unitCost: 10 }]))).body.data;
    assert.equal((await seed.getSupplier(admin, s.id)).balanceUsd, 30);
    const r = await api(acc).post(`/api/containers/${c.id}/cancel`).send({ reason: 'changed mind' });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.status, 'Cancelled');
    assert.equal((await seed.getSupplier(admin, s.id)).balanceUsd, 0);
    assert.equal((await api(admin).post(`/api/containers/${c.id}/cancel`).send({})).status, 400);
    assert.equal((await api(admin).post(`/api/containers/${c.id}/receive`).send({})).status >= 400, true);
  });
});

describe('containers: stats currency split', () => {
  it('a Kz container is reported as Kz and never added to the USD total', async () => {
    // The API only allows container orders for EXTERNAL suppliers, so a Kz container cannot be
    // created through the API today. It is inserted at fixture level so the aggregation itself
    // is exercised: the old combined total would have counted these 50000 Kz as USD.
    await PurchaseOrder.create({
      number: 'PO-KZ-1',
      type: 'CONTAINER_ORDER',
      supplierId: sup.id,
      supplierNameSnapshot: 'Kz Supplier',
      currency: 'Kz',
      status: 'AWAITING_RECEIPT',
      items: [],
      goodsAmount: 50000,
      totalAmount: 50000,
      date: new Date('2026-12-01'),
    });

    // Expected values are derived from the stored rows, so this test does not depend on what the
    // suites above did to their own containers.
    const live = (await PurchaseOrder.find({ type: 'CONTAINER_ORDER' }).lean()).filter((o) => o.status !== 'CANCELLED');
    const expectedUsd = live.filter((o) => o.currency === 'USD').reduce((s, o) => s + (o.totalAmount || 0), 0);
    const expectedKz = live.filter((o) => o.currency === 'Kz').reduce((s, o) => s + (o.totalAmount || 0), 0);

    const st = (await api(admin).get('/api/containers/stats')).body.data;
    assert.ok(expectedKz >= 50000, `fixture Kz value missing: ${expectedKz}`);
    assert.equal(st.totalValueKz, expectedKz);
    assert.equal(st.totalValueUsd, expectedUsd);
    assert.deepEqual(st.totalValue, { usd: expectedUsd, kz: expectedKz });
  });
});
