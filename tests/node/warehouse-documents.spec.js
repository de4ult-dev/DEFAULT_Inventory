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

// Every check is relative to what the warehouse held just before, so one test cannot break the next.
describe('warehouse on invoices and returns', () => {
  let from2;
  it('no warehouse = main warehouse, as before', async () => {
    const m0 = await inW(def); const w0 = await inW(w2);
    const r = await inv(sales);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.warehouseId, null);
    assert.equal(await inW(def), m0 - 2);
    assert.equal(await inW(w2), w0);
  });
  it('an invoice can sell from another warehouse; it cannot oversell it', async () => {
    const w0 = await inW(w2); const t0 = await total();
    assert.ok(w0 >= 3, `warehouse holds ${w0}`);
    const over = await inv(sales, { warehouseId: w2.id, items: [{ productId: prod.id, quantity: w0 + 1 }] });
    assert.equal(over.status, 400, JSON.stringify(over.body));
    assert.equal(await inW(w2), w0, 'a refused invoice leaves the warehouse untouched');
    const r = await inv(sales, { warehouseId: w2.id, items: [{ productId: prod.id, quantity: 3 }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.warehouseId, w2.id);
    from2 = r.body.data;
    assert.equal(await inW(w2), w0 - 3);
    assert.equal(await total(), t0 - 3);
  });
  it('a bad warehouse is refused', async () => {
    assert.equal((await inv(sales, { warehouseId: '64b000000000000000000000' })).status, 404);
    assert.equal((await inv(sales, { warehouseId: 'x' })).status, 400);
  });
  it('a return goes back to the invoice warehouse unless another is named', async () => {
    const w0 = await inW(w2); const m0 = await inW(def);
    const r = await api(sales).post('/api/returns').send({ invoiceId: from2.id, items: [{ productId: prod.id, quantity: 1 }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.warehouseId, w2.id);
    assert.equal(await inW(w2), w0 + 1);
    const r2 = await api(sales).post('/api/returns').send({ invoiceId: from2.id, warehouseId: def.id, items: [{ productId: prod.id, quantity: 1 }] });
    assert.equal(r2.status, 201, JSON.stringify(r2.body));
    assert.equal(r2.body.data.warehouseId, null);
    assert.equal(await inW(w2), w0 + 1);
    assert.equal(await inW(def), m0 + 1);
  });
  it('cancelling a return takes the goods out of the warehouse they went into', async () => {
    const rets = (await api(admin).get(`/api/returns?search=${from2.number}`)).body.data;
    const toW2 = rets.find((x) => x.warehouseId === w2.id);
    const w0 = await inW(w2);
    const c = await api(admin).post(`/api/returns/${toW2.id}/cancel`).send({ reason: 'test' });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.equal(await inW(w2), w0 - 1);
  });
  it('cancelling an invoice puts the stock back where it came from', async () => {
    const made = await inv(sales, { warehouseId: w2.id, items: [{ productId: prod.id, quantity: 1 }] });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const w0 = await inW(w2);
    const c = await api(admin).post(`/api/invoices/${made.body.data.id}/cancel`).send({ reason: 'test' });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.equal(await inW(w2), w0 + 1);
  });
});
