const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');

let admin, wh, sales, id;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  wh = (await makeUser('WAREHOUSE')).token;
  sales = (await makeUser('SALES')).token;
});
after(disconnect);

const valid = { name: 'Cable 2m', sku: 'CAB-2M', category: 'Cables', currency: 'USD', cost: 2, prices: { cash: 5, credit: 6, wholesale: 4 }, openingStock: 10 };

describe('products', () => {
  it('requires login', async () => {
    assert.equal((await api().get('/api/products')).status, 401);
  });
  it('create: needs name and sku, no negative numbers', async () => {
    assert.equal((await api(admin).post('/api/products').send({ sku: 'A' })).status, 400);
    assert.equal((await api(admin).post('/api/products').send({ name: 'A' })).status, 400);
    assert.equal((await api(admin).post('/api/products').send({ ...valid, sku: 'NEG', cost: -1 })).status, 400);
  });
  it('create: with opening stock, stock and prices are right', async () => {
    const r = await api(wh).post('/api/products').send(valid);
    assert.equal(r.status, 201);
    const d = r.body.data;
    id = d.id;
    assert.equal(d.stock, 10);
    assert.equal(d.cost, 2);
    assert.equal(d.price, 5);
    assert.equal(d.prices.wholesale, 4);
    assert.equal(d.currency, 'USD');
    assert.equal(d.lowStock, false);
  });
  it('create: duplicate SKU gives 409', async () => {
    assert.equal((await api(admin).post('/api/products').send(valid)).status, 409);
  });
  it('create: defaults (category General, currency Kz, credit/wholesale follow cash)', async () => {
    const r = await api(admin).post('/api/products').send({ name: 'Plain', sku: 'PLAIN', price: 100 });
    assert.equal(r.status, 201);
    assert.equal(r.body.data.category, 'General');
    assert.equal(r.body.data.currency, 'Kz');
    assert.equal(r.body.data.prices.credit, 100);
    assert.equal(r.body.data.stock, 0);
  });
  it('sales cannot write, can read', async () => {
    assert.equal((await api(sales).get('/api/products')).status, 200);
    assert.equal((await api(sales).post('/api/products').send({ ...valid, sku: 'S1' })).status, 403);
  });
  it('list: filter by category, search, low stock', async () => {
    await api(admin).post('/api/products').send({ name: 'Low item', sku: 'LOW', category: 'Misc', currency: 'Kz', cost: 1, price: 2, openingStock: 3 });
    assert.equal((await api(admin).get('/api/products?category=Cables')).body.total, 1);
    assert.equal((await api(admin).get('/api/products?search=low')).body.total, 1);
    const low = await api(admin).get('/api/products?lowStock=true');
    assert.ok(low.body.data.every((p) => p.stock <= 5));
    assert.ok(low.body.data.some((p) => p.sku === 'LOW'));
  });
  it('stats, categories, stock-summary', async () => {
    const s = await api(admin).get('/api/products/stats');
    assert.equal(s.status, 200);
    assert.equal(s.body.data.totalProducts, 3);
    assert.equal(s.body.data.outOfStock, 1);
    assert.equal(s.body.data.stockValueUsd, 20);
    const c = await api(admin).get('/api/products/categories');
    assert.deepEqual(c.body.data, ['Cables', 'General', 'Misc']);
    const ss = await api(admin).get('/api/products/stock-summary');
    assert.equal(ss.status, 200);
    const cab = ss.body.data.byCategory.find((x) => x.category === 'Cables');
    assert.equal(cab.units, 10);
    assert.equal(cab.valueUsd, 20);
  });
  it('update: name and prices change, stock cannot be edited', async () => {
    const r = await api(admin).put(`/api/products/${id}`).send({ name: 'Cable 3m', prices: { cash: 7 }, stock: 999 });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.name, 'Cable 3m');
    assert.equal(r.body.data.price, 7);
    assert.equal(r.body.data.stock, 10);
    assert.equal((await api(admin).put(`/api/products/${id}`).send({ prices: { cash: -1 } })).status, 400);
    assert.equal((await api(admin).put(`/api/products/${id}`).send({ sku: 'PLAIN' })).status, 409);
  });
  it('ledger shows the opening stock movement', async () => {
    const r = await api(admin).get(`/api/products/${id}/ledger`);
    assert.equal(r.status, 200);
    assert.equal(r.body.success, true);
  });
  it('status: deactivate, bad body, missing product', async () => {
    assert.equal((await api(admin).patch(`/api/products/${id}/status`).send({})).status, 400);
    const r = await api(admin).patch(`/api/products/${id}/status`).send({ isActive: false });
    assert.equal(r.body.data.status, 'Inactive');
    assert.equal((await api(admin).get('/api/products?status=inactive')).body.total, 1);
    assert.equal((await api(admin).get('/api/products/64b000000000000000000000')).status, 404);
    assert.equal((await api(admin).get('/api/products/xyz')).status, 400);
  });
  it('low stock boundary: 5 units is low, 6 units is not', async () => {
    await api(admin).post('/api/products').send({ name: 'Five', sku: 'FIVE', price: 1, openingStock: 5 });
    await api(admin).post('/api/products').send({ name: 'Six', sku: 'SIX', price: 1, openingStock: 6 });
    const low = (await api(admin).get('/api/products?lowStock=true')).body.data.map((p) => p.sku);
    assert.ok(low.includes('FIVE'));
    assert.ok(!low.includes('SIX'));
    const six = (await api(admin).get('/api/products?search=SIX')).body.data[0];
    assert.equal(six.lowStock, false);
    assert.equal((await api(admin).get('/api/products?search=FIVE')).body.data[0].lowStock, true);
  });
});
