const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const { receiveStock } = require('../../src/modules/inventory/inventory.service');

let admin, wh, whUser, cust, outP, inP, w2, def;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  ({ token: wh, user: whUser } = await makeUser('WAREHOUSE'));
  cust = await seed.customer(admin);
  outP = await seed.product(admin, { openingStock: 10 }); // we give this one
  inP = await seed.product(admin, { openingStock: 4 });  // customer returns this one
  w2 = (await api(admin).post('/api/warehouses').send({ name: 'EX Store' })).body.data;
  def = (await api(admin).get('/api/warehouses')).body.data.find((x) => x.isDefault);
  await receiveStock({ productId: outP.id, quantity: 6, unitCost: 5, currency: outP.currency, warehouseId: w2.id, referenceType: 'ADJUSTMENT', referenceNumber: 'EXW1' });
});
after(disconnect);

const inW = async (w, p) => {
  const r = (await api(admin).get(`/api/warehouses/${w.id}/stock`)).body.data.find((i) => i.productId === p.id);
  return r ? r.available : 0;
};
const body = (over = {}) => ({ customerId: cust.id, fromProductId: inP.id, toProductId: outP.id, quantity: 2, reason: 'Wrong size', ...over });

describe('exchange warehouse', () => {
  it('immediate exchange in another warehouse; cancel restores the same warehouse', async () => {
    const o0 = await inW(w2, outP); const i0 = await inW(w2, inP); const mo0 = await inW(def, outP);
    const r = await api(admin).post('/api/exchanges').send(body({ status: 'COMPLETED', warehouseId: w2.id }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.warehouseId, w2.id);
    assert.equal(await inW(w2, outP), o0 - 2);
    assert.equal(await inW(w2, inP), i0 + 2);
    assert.equal(await inW(def, outP), mo0);
    const c = await api(admin).post(`/api/exchanges/${r.body.data.id}/cancel`).send({ reason: 'test' });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.equal(await inW(w2, outP), o0);
    assert.equal(await inW(w2, inP), i0);
  });
  it('pending exchange keeps its warehouse and moves stock there on complete', async () => {
    const o0 = await inW(w2, outP);
    const r = await api(admin).post('/api/exchanges').send(body({ warehouseId: w2.id }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.warehouseId, w2.id);
    assert.equal(await inW(w2, outP), o0);
    const c = await api(wh).post(`/api/exchanges/${r.body.data.id}/complete`).send({});
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.equal(await inW(w2, outP), o0 - 2);
  });
  it('no warehouse = main warehouse, as before', async () => {
    const mo0 = await inW(def, outP);
    const r = await api(admin).post('/api/exchanges').send(body({ status: 'COMPLETED' }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.warehouseId, null);
    assert.equal(await inW(def, outP), mo0 - 2);
  });
  it('cannot give more than the chosen warehouse holds', async () => {
    const o0 = await inW(w2, outP);
    const r = await api(admin).post('/api/exchanges').send(body({ status: 'COMPLETED', warehouseId: w2.id, quantity: o0 + 1 }));
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(await inW(w2, outP), o0);
  });
  it('a bad warehouse is refused', async () => {
    assert.equal((await api(admin).post('/api/exchanges').send(body({ warehouseId: '64b000000000000000000000' }))).status, 404);
    assert.equal((await api(admin).post('/api/exchanges').send(body({ warehouseId: 'x' }))).status, 400);
  });
  it('a draft keeps its warehouse and posts into it', async () => {
    const d = await api(admin).post('/api/exchanges/drafts').send(body({ warehouseId: w2.id }));
    assert.equal(d.status, 201, JSON.stringify(d.body));
    const o0 = await inW(w2, outP);
    const p = await api(admin).post(`/api/exchanges/drafts/${d.body.data.id}/post`).send({ complete: true });
    assert.equal(p.status, 201, JSON.stringify(p.body));
    assert.equal(p.body.data.warehouseId, w2.id);
    assert.equal(await inW(w2, outP), o0 - 2);
  });
  it('a blocked warehouse gives 403 on create, draft and complete', async () => {
    const pend = await api(admin).post('/api/exchanges').send(body({ warehouseId: w2.id }));
    assert.equal(pend.status, 201, JSON.stringify(pend.body));
    assert.equal((await api(admin).patch(`/api/users/${whUser._id}`).send({ blockedWarehouseIds: [w2.id] })).status, 200);
    assert.equal((await api(wh).post('/api/exchanges').send(body({ warehouseId: w2.id }))).status, 403);
    assert.equal((await api(wh).post('/api/exchanges/drafts').send(body({ warehouseId: w2.id }))).status, 403);
    assert.equal((await api(wh).post(`/api/exchanges/${pend.body.data.id}/complete`).send({})).status, 403);
  });
});
