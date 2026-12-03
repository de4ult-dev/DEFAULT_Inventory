const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin, acc, accUser, loc, pk, w2, def;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  ({ token: acc, user: accUser } = await makeUser('ACCOUNTANT'));
  loc = await seed.supplier(admin, { type: 'LOCAL' });
  pk = await seed.product(admin, { currency: 'Kz', cost: 0, openingStock: 0, prices: { cash: 500, credit: 600, wholesale: 400 } });
  w2 = (await api(admin).post('/api/warehouses').send({ name: 'LP Store' })).body.data;
  def = (await api(admin).get('/api/warehouses')).body.data.find((x) => x.isDefault);
});
after(disconnect);

const inW = async (w) => {
  const r = (await api(admin).get(`/api/warehouses/${w.id}/stock`)).body.data.find((i) => i.productId === pk.id);
  return r ? r.available : 0;
};
const lp = (over = {}) => ({ supplierId: loc.id, items: [{ productId: pk.id, quantity: 4, unitCost: 100 }], ...over });

describe('local purchase warehouse', () => {
  it('no warehouse = main warehouse, as before', async () => {
    const m0 = await inW(def);
    const r = await api(acc).post('/api/purchases/local').send(lp());
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.warehouseId, null);
    assert.equal(await inW(def), m0 + 4);
  });
  it('received into another warehouse', async () => {
    const m0 = await inW(def); const w0 = await inW(w2);
    const r = await api(acc).post('/api/purchases/local').send(lp({ warehouseId: w2.id }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.warehouseId, w2.id);
    assert.equal(await inW(w2), w0 + 4);
    assert.equal(await inW(def), m0);
  });
  it('a draft keeps its warehouse and receives into it', async () => {
    const w0 = await inW(w2);
    const d = await api(acc).post('/api/purchases/local').send(lp({ status: 'DRAFT', warehouseId: w2.id }));
    assert.equal(d.status, 201, JSON.stringify(d.body));
    assert.equal(d.body.data.warehouseId, w2.id);
    assert.equal(await inW(w2), w0);
    const rc = await api(admin).post(`/api/purchases/${d.body.data.id}/receive`);
    assert.equal(rc.status, 200, JSON.stringify(rc.body));
    assert.equal(await inW(w2), w0 + 4);
  });
  it('a bad warehouse is refused, also for a draft', async () => {
    assert.equal((await api(acc).post('/api/purchases/local').send(lp({ warehouseId: '64b000000000000000000000' }))).status, 404);
    assert.equal((await api(acc).post('/api/purchases/local').send(lp({ status: 'DRAFT', warehouseId: 'x' }))).status, 400);
  });
  it('a blocked warehouse gives 403 on create and on receive', async () => {
    const d = await api(admin).post('/api/purchases/local').send(lp({ status: 'DRAFT', warehouseId: w2.id }));
    assert.equal(d.status, 201, JSON.stringify(d.body));
    assert.equal((await api(admin).patch(`/api/users/${accUser._id}`).send({ blockedWarehouseIds: [w2.id] })).status, 200);
    assert.equal((await api(acc).post('/api/purchases/local').send(lp({ warehouseId: w2.id }))).status, 403);
    assert.equal((await api(acc).post(`/api/purchases/${d.body.data.id}/receive`)).status, 403);
    assert.equal((await api(acc).post('/api/purchases/local').send(lp())).status, 201, 'main warehouse still allowed');
  });
});
