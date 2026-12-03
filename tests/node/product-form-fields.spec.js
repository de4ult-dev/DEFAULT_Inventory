const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin, wh, lowOne, cleanOne;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  wh = (await makeUser('WAREHOUSE')).token;
});
after(disconnect);

describe('product form fields', () => {
  it('saves the unit, the minimum stock, the description and the status', async () => {
    const r = await api(admin).post('/api/products').send({
      name: 'PF Bottle', sku: 'PF-BTL-1', unit: 'box', minStock: 12, notes: 'kept cold',
      currency: 'USD', cost: 3, prices: { cash: 6, credit: 7, wholesale: 5 }, openingStock: 0,
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const p = r.body.data;
    assert.equal(p.unit, 'box');
    assert.equal(p.minStock, 12);
    assert.equal(p.notes, 'kept cold');
    assert.equal(p.lowStock, true, 'nothing on hand is below a minimum of 12');
    lowOne = p;
  });

  it('accepts the description name too and can start inactive', async () => {
    const r = await api(admin).post('/api/products').send({
      name: 'PF Stopped', sku: 'PF-STP-1', description: 'not sold any more', status: 'Inactive', currency: 'Kz', prices: { cash: 1 },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.notes, 'not sold any more');
    assert.equal(r.body.data.isActive, false);
  });

  it('refuses a negative minimum', async () => {
    const r = await api(admin).post('/api/products').send({ name: 'PF Bad', sku: 'PF-BAD-1', minStock: -3, prices: { cash: 1 } });
    assert.equal(r.status, 400);
  });

  it('edits the new fields', async () => {
    const r = await api(admin).put(`/api/products/${lowOne.id}`).send({ unit: 'carton', minStock: 5, notes: 'moved to the cold room' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.unit, 'carton');
    assert.equal(r.body.data.minStock, 5);
    assert.equal(r.body.data.notes, 'moved to the cold room');
  });

  it('uses the product minimum in the low filter', async () => {
    const inStock = await api(admin).post('/api/products').send({ name: 'PF On hand', sku: 'PF-ONH-1', minStock: 20, currency: 'USD', prices: { cash: 2 }, openingStock: 4 });
    assert.equal(inStock.status, 201, JSON.stringify(inStock.body));
    const rows = (await api(admin).get('/api/products?stockStatus=low')).body.data;
    assert.ok(rows.some((p) => p.id === inStock.body.data.id), 'four on hand is below its own minimum of twenty');
    const stats = (await api(admin).get('/api/products/stats')).body.data;
    assert.ok(stats.lowStock >= 1);
  });
});

describe('product delete', () => {
  it('deletes a product nobody ever touched', async () => {
    const made = await api(admin).post('/api/products').send({ name: 'PF Never used', sku: 'PF-NEW-1', prices: { cash: 1 } });
    const r = await api(admin).delete(`/api/products/${made.body.data.id}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await api(admin).get(`/api/products/${made.body.data.id}`)).status, 404);
  });

  it('refuses a product with stock history and says what to do instead', async () => {
    const made = await api(admin).post('/api/products').send({ name: 'PF Moved', sku: 'PF-MVD-1', currency: 'USD', prices: { cash: 1 }, openingStock: 5 });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const r = await api(admin).delete(`/api/products/${made.body.data.id}`);
    assert.equal(r.status, 409);
    assert.match(r.body.message, /Inactive/);
    assert.equal((await api(admin).get(`/api/products/${made.body.data.id}`)).status, 200, 'the product is still there');
  });

  it('keeps the delete away from roles that only read', async () => {
    const made = await api(admin).post('/api/products').send({ name: 'PF Role', sku: 'PF-ROL-1', prices: { cash: 1 } });
    const r = await api(wh).delete(`/api/products/${made.body.data.id}`);
    assert.equal(r.status, 403);
  });
});
