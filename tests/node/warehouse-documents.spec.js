const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const { receiveStock } = require('../../src/modules/inventory/inventory.service');

let admin, sales, cust, prod, w2, def;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  sales = (await makeUser('SALES')).token;
  prod = await seed.product(admin, { openingStock: 10, cost: 5 });
  cust = await seed.customer(admin);
  w2 = (await api(admin).post('/api/warehouses').send({ name: 'WD Store' })).body.data;
  def = (await api(admin).get('/api/warehouses')).body.data.find((x) => x.isDefault);
  await receiveStock({ productId: prod.id, quantity: 6, unitCost: 5, currency: prod.currency, warehouseId: w2.id, referenceType: 'ADJUSTMENT', referenceNumber: 'WD1' });
});
after(disconnect);

const total = async () => (await seed.getProduct(admin, prod.id)).stock;
const inW = async (w) => {
  const r = (await api(admin).get(`/api/warehouses/${w.id}/stock`)).body.data.find((i) => i.productId === prod.id);
  return r ? r.available : 0;
};
const inv = (token, extra = {}) => api(token).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 2 }], ...extra });

describe('warehouse on invoices and returns', () => {
  it('no warehouse = main warehouse, as before', async () => {
    const r = await inv(sales);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.warehouseId, null);
    assert.equal(await inW(def), 8);
    assert.equal(await inW(w2), 6);
  });
  it('an invoice can sell from another warehouse; it cannot oversell it', async () => {
    const before = await inW(w2);
    const over = await inv(sales, { warehouseId: w2.id, items: [{ productId: prod.id, quantity: 7 }] });
    assert.equal(over.status, 400, JSON.stringify(over.body));
    assert.equal(await inW(w2), before, 'a refused invoice must leave the warehouse untouched');
    assert.equal(before, 6, 'warehouse stock before selling');
    const r = await inv(sales, { warehouseId: w2.id, items: [{ productId: prod.id, quantity: 4 }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.warehouseId, w2.id);
    assert.equal(await inW(w2), 2);
    assert.equal(await total(), 10);
  });
  it('a bad or blocked warehouse is refused', async () => {
    assert.equal((await inv(sales, { warehouseId: '64b000000000000000000000' })).status, 404);
    assert.equal((await inv(sales, { warehouseId: 'x' })).status, 400);
  });
  it('a return goes back to the invoice warehouse unless another is named', async () => {
    const list = (await api(admin).get('/api/invoices')).body.data;
    const from2 = list.find((i) => i.warehouseId === w2.id);
    const r = await api(sales).post('/api/returns').send({ invoiceId: from2.id, items: [{ productId: prod.id, quantity: 1 }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.warehouseId, w2.id);
    assert.equal(await inW(w2), 3);
    const r2 = await api(sales).post('/api/returns').send({ invoiceId: from2.id, warehouseId: def.id, items: [{ productId: prod.id, quantity: 1 }] });
    assert.equal(r2.status, 201, JSON.stringify(r2.body));
    assert.equal(r2.body.data.warehouseId, null);
    assert.equal(await inW(w2), 3);
    assert.equal(await inW(def), 9);
  });
  it('cancelling a return takes the goods out of the warehouse they went into', async () => {
    const rets = (await api(admin).get('/api/returns')).body.data;
    const toW2 = rets.find((x) => x.warehouseId === w2.id);
    const c = await api(admin).post(`/api/returns/${toW2.id}/cancel`).send({ reason: 'test' });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.equal(await inW(w2), 2);
  });
  it('cancelling an invoice puts the stock back where it came from', async () => {
    const made = await inv(sales, { warehouseId: w2.id, items: [{ productId: prod.id, quantity: 1 }] });
    assert.equal(await inW(w2), 1);
    const c = await api(admin).post(`/api/invoices/${made.body.data.id}/cancel`).send({ reason: 'test' });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.equal(await inW(w2), 2);
  });
  it('an invoice can sell from another warehouse; it cannot oversell it', async () => {
    const before = await inW(w2);
    const over = await inv(sales, { warehouseId: w2.id, items: [{ productId: prod.id, quantity: 7 }] });
    assert.equal(over.status, 400, JSON.stringify(over.body));
    assert.equal(await inW(w2), before, 'a refused invoice must leave the warehouse untouched');
    assert.equal(before, 6, 'warehouse stock before selling');
    const r = await inv(sales, { warehouseId: w2.id, items: [{ productId: prod.id, quantity: 4 }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.warehouseId, w2.id);
    assert.equal(await inW(w2), 2);
    assert.equal(await total(), 10);
  });
  it('a bad or blocked warehouse is refused', async () => {
    assert.equal((await inv(sales, { warehouseId: '64b000000000000000000000' })).status, 404);
    assert.equal((await inv(sales, { warehouseId: 'x' })).status, 400);
  });
  it('a return goes back to the invoice warehouse unless another is named', async () => {
    const list = (await api(admin).get('/api/invoices')).body.data;
    const from2 = list.find((i) => i.warehouseId === w2.id);
    const r = await api(sales).post('/api/returns').send({ invoiceId: from2.id, items: [{ productId: prod.id, quantity: 1 }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.warehouseId, w2.id);
    assert.equal(await inW(w2), 3);
    const r2 = await api(sales).post('/api/returns').send({ invoiceId: from2.id, warehouseId: def.id, items: [{ productId: prod.id, quantity: 1 }] });
    assert.equal(r2.status, 201, JSON.stringify(r2.body));
    assert.equal(r2.body.data.warehouseId, null);
    assert.equal(await inW(w2), 3);
    assert.equal(await inW(def), 9);
  });
  it('cancelling a return takes the goods out of the warehouse they went into', async () => {
    const rets = (await api(admin).get('/api/returns')).body.data;
    const toW2 = rets.find((x) => x.warehouseId === w2.id);
    const c = await api(admin).post(`/api/returns/${toW2.id}/cancel`).send({ reason: 'test' });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.equal(await inW(w2), 2);
  });
  it('cancelling an invoice puts the stock back where it came from', async () => {
    const from2 = (await api(admin).get('/api/invoices')).body.data.find((i) => i.warehouseId === w2.id);
    const c = await api(admin).post(`/api/invoices/${from2.id}/cancel`).send({ reason: 'test' });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.equal(await inW(w2), 6);
  });
});
