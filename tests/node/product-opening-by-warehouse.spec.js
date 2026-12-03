const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin, w2;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  w2 = (await api(admin).post('/api/warehouses').send({ name: 'PO Luanda' })).body.data;
});
after(disconnect);

const whQty = async (wid, pid) => {
  const r = (await api(admin).get(`/api/warehouses/${wid}/stock`)).body.data.find((i) => i.productId === pid);
  return r ? r.available : 0;
};

describe('opening stock per warehouse', () => {
  it('puts each quantity into its own warehouse and the total on the product', async () => {
    const def = (await api(admin).get('/api/warehouses')).body.data.find((w) => w.isDefault);
    const r = await api(admin).post('/api/products').send({
      name: 'POW Split', sku: 'POW-SPL-1', currency: 'USD', cost: 2, prices: { cash: 4 },
      openingStockByWarehouse: [{ warehouseId: def.id, quantity: 6 }, { warehouseId: w2.id, quantity: 4 }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const id = r.body.data.id;
    assert.equal(r.body.data.stock, 10, 'the product total is the sum of the two openings');
    assert.equal(await whQty(def.id, id), 6);
    assert.equal(await whQty(w2.id, id), 4);
  });

  it('still takes one openingStock into the default warehouse', async () => {
    const def = (await api(admin).get('/api/warehouses')).body.data.find((w) => w.isDefault);
    const r = await api(admin).post('/api/products').send({ name: 'POW Single', sku: 'POW-SIN-1', currency: 'USD', prices: { cash: 1 }, openingStock: 3 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.stock, 3);
    assert.equal(await whQty(def.id, r.body.data.id), 3);
  });

  it('refuses a bad warehouse before the product is written', async () => {
    const before = (await api(admin).get('/api/products?search=POW%20Ghost')).body.data.length;
    const r = await api(admin).post('/api/products').send({
      name: 'POW Ghost', sku: 'POW-GHO-1', currency: 'USD', prices: { cash: 1 },
      openingStockByWarehouse: [{ warehouseId: '64b7f0a0a0a0a0a0a0a0a0a0', quantity: 2 }],
    });
    assert.equal(r.status, 404);
    const after = (await api(admin).get('/api/products?search=POW%20Ghost')).body.data.length;
    assert.equal(after, before, 'no product was left behind');
  });
});
