const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const { receiveStock } = require('../../src/modules/inventory/inventory.service');

let admin, sales, salesUser, cust, prod, w2, def;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  ({ token: sales, user: salesUser } = await makeUser('SALES'));
  prod = await seed.product(admin, { openingStock: 10, cost: 5 });
  cust = await seed.customer(admin);
  w2 = (await api(admin).post('/api/warehouses').send({ name: 'DR Store' })).body.data;
  def = (await api(admin).get('/api/warehouses')).body.data.find((x) => x.isDefault);
  await receiveStock({ productId: prod.id, quantity: 6, unitCost: 5, currency: prod.currency, warehouseId: w2.id, referenceType: 'ADJUSTMENT', referenceNumber: 'DRW1' });
});
after(disconnect);

const inW = async (w) => {
  const r = (await api(admin).get(`/api/warehouses/${w.id}/stock`)).body.data.find((i) => i.productId === prod.id);
  return r ? r.available : 0;
};
const draft = (over = {}) => ({ customerId: cust.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 2 }], ...over });

describe('drafts choose a warehouse', () => {
  let inv;
  it('an invoice draft keeps its warehouse and posts from it', async () => {
    const d = await api(sales).post('/api/invoices/drafts').send(draft({ warehouseId: w2.id }));
    assert.equal(d.status, 201, JSON.stringify(d.body));
    assert.equal(d.body.data.warehouseId, w2.id);
    const w0 = await inW(w2);
    const p = await api(sales).post(`/api/invoices/drafts/${d.body.data.id}/post`).send({});
    assert.equal(p.status, 201, JSON.stringify(p.body));
    assert.equal(p.body.data.warehouseId, w2.id);
    assert.equal(await inW(w2), w0 - 2);
    inv = p.body.data;
  });
  it('an invoice draft without a warehouse posts from the main warehouse, as before', async () => {
    const d = await api(sales).post('/api/invoices/drafts').send(draft());
    assert.equal(d.body.data.warehouseId, null);
    const m0 = await inW(def);
    const p = await api(sales).post(`/api/invoices/drafts/${d.body.data.id}/post`).send({});
    assert.equal(p.status, 201, JSON.stringify(p.body));
    assert.equal(await inW(def), m0 - 2);
  });
  it('a return draft without a warehouse follows the invoice warehouse', async () => {
    const d = await api(sales).post('/api/returns/drafts').send({ invoiceId: inv.id, items: [{ productId: prod.id, quantity: 1 }] });
    assert.equal(d.status, 201, JSON.stringify(d.body));
    assert.equal(d.body.data.warehouseId, null);
    const w0 = await inW(w2);
    const p = await api(sales).post(`/api/returns/drafts/${d.body.data.id}/post`).send({});
    assert.equal(p.status, 201, JSON.stringify(p.body));
    assert.equal(p.body.data.warehouseId, w2.id);
    assert.equal(await inW(w2), w0 + 1);
  });
  it('a return draft with a warehouse posts into it', async () => {
    const d = await api(sales).post('/api/returns/drafts').send({ invoiceId: inv.id, warehouseId: def.id, items: [{ productId: prod.id, quantity: 1 }] });
    assert.equal(d.status, 201, JSON.stringify(d.body));
    assert.equal(d.body.data.warehouseId, def.id);
    const m0 = await inW(def);
    const p = await api(sales).post(`/api/returns/drafts/${d.body.data.id}/post`).send({});
    assert.equal(p.status, 201, JSON.stringify(p.body));
    assert.equal(await inW(def), m0 + 1);
  });
  it('a bad warehouse is refused on a draft', async () => {
    assert.equal((await api(sales).post('/api/invoices/drafts').send(draft({ warehouseId: '64b000000000000000000000' }))).status, 404);
    assert.equal((await api(sales).post('/api/invoices/drafts').send(draft({ warehouseId: 'x' }))).status, 400);
    assert.equal((await api(sales).post('/api/returns/drafts').send({ warehouseId: 'x', items: [{ productId: prod.id, quantity: 1 }] })).status, 400);
  });
  it('a blocked warehouse gives 403 on draft save and on post', async () => {
    const d = await api(admin).post('/api/invoices/drafts').send(draft({ warehouseId: w2.id }));
    assert.equal(d.status, 201, JSON.stringify(d.body));
    assert.equal((await api(admin).patch(`/api/users/${salesUser._id}`).send({ blockedWarehouseIds: [w2.id] })).status, 200);
    assert.equal((await api(sales).post('/api/invoices/drafts').send(draft({ warehouseId: w2.id }))).status, 403);
    assert.equal((await api(sales).post('/api/returns/drafts').send({ warehouseId: w2.id, items: [{ productId: prod.id, quantity: 1 }] })).status, 403);
    assert.equal((await api(sales).post(`/api/invoices/drafts/${d.body.data.id}/post`).send({})).status, 403);
  });
});
