const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const StockMove = require('../../src/modules/inventory/stockMove');

let admin, mgr, wh, sales, prod, w2, w3, def;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  wh = (await makeUser('WAREHOUSE')).token;
  sales = (await makeUser('SALES')).token;
  prod = await seed.product(admin, { openingStock: 20, cost: 5 });
  w2 = (await api(admin).post('/api/warehouses').send({ name: 'TW Luanda' })).body.data;
  w3 = (await api(admin).post('/api/warehouses').send({ name: 'TW Benguela' })).body.data;
  def = (await api(admin).get('/api/warehouses')).body.data.find((x) => x.isDefault);
});
after(disconnect);

const total = async () => (await seed.getProduct(admin, prod.id)).stock;
const qty = async (w) => {
  const r = (await api(admin).get(`/api/warehouses/${w.id}/stock`)).body.data.find((i) => i.productId === prod.id);
  return r ? r.available : 0;
};
const send = (token, body) => api(token).post('/api/warehouse-transfers').send(body);
const line = (q) => [{ productId: prod.id, quantity: q }];

describe('warehouse transfers', () => {
  let t1;
  it('validates and checks who may', async () => {
    assert.equal((await send(sales, { toWarehouseId: w2.id, items: line(1) })).status, 403);
    assert.equal((await send(wh, { toWarehouseId: w2.id, items: [] })).status, 400);
    assert.equal((await send(wh, { toWarehouseId: w2.id, items: line(0) })).status, 400);
    assert.equal((await send(wh, { items: line(1) })).status, 400, 'same warehouse (main to main)');
    assert.equal((await send(wh, { toWarehouseId: w2.id, items: line(500) })).status, 400, 'not enough stock');
    assert.equal((await total()), 20);
  });
  it('send takes stock out of the source; the total drops while in transit', async () => {
    const r = await send(wh, { toWarehouseId: w2.id, items: line(8), notes: 'first' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    t1 = r.body.data;
    assert.match(t1.number, /^TRS-/);
    assert.equal(t1.status, 'IN_TRANSIT');
    assert.equal(await total(), 12);
    assert.equal(await qty(w2), 0);
  });
  it('full receipt puts it in the receiving warehouse', async () => {
    const r = await api(wh).post(`/api/warehouse-transfers/${t1.id}/receive`).send({});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'RECEIVED');
    assert.equal(await total(), 20);
    assert.equal(await qty(w2), 8);
    assert.equal((await api(wh).post(`/api/warehouse-transfers/${t1.id}/receive`).send({})).status, 409);
    assert.equal((await api(wh).post(`/api/warehouse-transfers/${t1.id}/cancel`).send({})).status, 409);
  });
  it('cancel in transit returns the stock to the source', async () => {
    const t = (await send(wh, { fromWarehouseId: w2.id, toWarehouseId: w3.id, items: line(3) })).body.data;
    assert.equal(await qty(w2), 5);
    const r = await api(wh).post(`/api/warehouse-transfers/${t.id}/cancel`).send({ reason: 'wrong store' });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.status, 'CANCELLED');
    assert.equal(await qty(w2), 8);
    assert.equal(await total(), 20);
  });
  let t3;
  it('a shortfall is a difference under review; stock stays out of both warehouses', async () => {
    t3 = (await send(wh, { fromWarehouseId: w2.id, toWarehouseId: w3.id, items: line(6) })).body.data;
    assert.equal((await api(wh).post(`/api/warehouse-transfers/${t3.id}/receive`).send({ items: [{ productId: prod.id, receivedQuantity: 7 }] })).status, 400, 'more than sent');
    const r = await api(wh).post(`/api/warehouse-transfers/${t3.id}/receive`).send({ items: [{ productId: prod.id, receivedQuantity: 4 }], notes: 'box missing' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'RECEIVED_WITH_DIFFERENCES');
    assert.equal(r.body.data.differences[0].quantity, 2);
    assert.equal(r.body.data.differences[0].status, 'UNDER_REVIEW');
    assert.equal(await qty(w3), 4);
    assert.equal(await qty(w2), 2);
    assert.equal(await total(), 18);
    const open = await api(admin).get('/api/warehouse-transfers?underReview=true');
    assert.ok(open.body.data.some((x) => x.id === t3.id));
  });
  it('only a manager decides; write-off keeps it out of stock', async () => {
    const body = { productId: prod.id, resolution: 'WRITE_OFF', notes: 'lost in transport' };
    assert.equal((await api(wh).post(`/api/warehouse-transfers/${t3.id}/differences/resolve`).send(body)).status, 403);
    assert.equal((await api(mgr).post(`/api/warehouse-transfers/${t3.id}/differences/resolve`).send({ ...body, resolution: 'X' })).status, 400);
    const r = await api(mgr).post(`/api/warehouse-transfers/${t3.id}/differences/resolve`).send(body);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.differences[0].status, 'WRITTEN_OFF');
    assert.equal(r.body.data.status, 'RECEIVED');
    assert.equal(r.body.data.hasOpenDifferences, false);
    assert.equal(await total(), 18);
    assert.equal((await api(mgr).post(`/api/warehouse-transfers/${t3.id}/differences/resolve`).send(body)).status, 409);
  });
  it('a found difference goes into the receiving warehouse', async () => {
    const t = (await send(wh, { fromWarehouseId: w3.id, toWarehouseId: def.id, items: line(3) })).body.data;
    await api(wh).post(`/api/warehouse-transfers/${t.id}/receive`).send({ items: [{ productId: prod.id, receivedQuantity: 1 }] });
    assert.equal(await total(), 16);
    const r = await api(admin).post(`/api/warehouse-transfers/${t.id}/differences/resolve`).send({ productId: prod.id, resolution: 'FOUND' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await total(), 18);
    assert.equal(r.body.data.status, 'RECEIVED');
  });
  it('movements carry the transfer number and warehouse', async () => {
    const moves = await StockMove.find({ referenceType: 'WAREHOUSE_TRANSFER', referenceNumber: t1.number });
    assert.equal(moves.length, 2);
    assert.equal(moves.filter((m) => m.warehouseId).length, 1);
  });
});
