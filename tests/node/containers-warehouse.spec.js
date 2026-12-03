const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin, wh, whUser, sup, p1, w2, def;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  ({ token: wh, user: whUser } = await makeUser('WAREHOUSE'));
  sup = await seed.supplier(admin);
  p1 = await seed.product(admin, { openingStock: 0, cost: 0 });
  w2 = (await api(admin).post('/api/warehouses').send({ name: 'CT Store' })).body.data;
  def = (await api(admin).get('/api/warehouses')).body.data.find((x) => x.isDefault);
});
after(disconnect);

const inW = async (w, field = 'available') => {
  const r = (await api(admin).get(`/api/warehouses/${w.id}/stock`)).body.data.find((i) => i.productId === p1.id);
  return r ? r[field] : 0;
};
const newContainer = async (qty = 10) => {
  const r = await api(admin).post('/api/containers').send({ supplierId: sup.id, containerNumber: 'MSKU-W', departureDate: '2026-11-01', estimatedArrival: '2026-12-15', items: [{ productId: p1.id, quantity: qty, unitCost: 10 }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.data;
};

describe('container receipt warehouse', () => {
  it('no warehouse = main warehouse, as before', async () => {
    const c = await newContainer(); const m0 = await inW(def);
    const r = await api(wh).post(`/api/containers/${c.id}/receive`).send({});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.receipt.warehouseId == null, true);
    assert.equal(await inW(def), m0 + 10);
  });
  it('receipt into another warehouse, damaged goods too', async () => {
    const c = await newContainer(); const m0 = await inW(def); const w0 = await inW(w2); const d0 = await inW(w2, 'damaged');
    const r = await api(wh).post(`/api/containers/${c.id}/receive`).send({ warehouseId: w2.id, items: [{ productId: p1.id, quantity: 10, damagedQuantity: 2, unitCost: 10 }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(String(r.body.data.receipt.warehouseId), w2.id);
    assert.equal(await inW(w2), w0 + 8);
    assert.equal(await inW(w2, 'damaged'), d0 + 2);
    assert.equal(await inW(def), m0);
  });
  it('a bad warehouse is refused and nothing is received', async () => {
    const c = await newContainer(); const m0 = await inW(def);
    assert.equal((await api(wh).post(`/api/containers/${c.id}/receive`).send({ warehouseId: '64b000000000000000000000' })).status, 404);
    assert.equal((await api(wh).post(`/api/containers/${c.id}/receive`).send({ warehouseId: 'x' })).status, 400);
    assert.equal(await inW(def), m0);
  });
  it('a blocked warehouse gives 403', async () => {
    const c = await newContainer();
    assert.equal((await api(admin).patch(`/api/users/${whUser._id}`).send({ blockedWarehouseIds: [w2.id] })).status, 200);
    assert.equal((await api(wh).post(`/api/containers/${c.id}/receive`).send({ warehouseId: w2.id })).status, 403);
    assert.equal((await api(wh).post(`/api/containers/${c.id}/receive`).send({})).status, 200, 'main warehouse still allowed');
  });
});
