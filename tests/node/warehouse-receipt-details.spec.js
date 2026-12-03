const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin, wh, w2, usdProd, kzProd;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  wh = (await makeUser('WAREHOUSE')).token;
  usdProd = await seed.product(admin, { openingStock: 20, cost: 5, currency: 'USD' });
  kzProd = await seed.product(admin, { openingStock: 20, cost: 1000, currency: 'Kz' });
  w2 = (await api(admin).post('/api/warehouses').send({ name: 'RD Luanda' })).body.data;
});
after(disconnect);

describe('warehouse receipt details', () => {
  let t;
  it('records the driver on the transfer', async () => {
    const r = await api(wh).post('/api/warehouse-transfers').send({
      toWarehouseId: w2.id, driver: 'Mario Kiala',
      items: [{ productId: usdProd.id, quantity: 10 }, { productId: kzProd.id, quantity: 10 }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.driver, 'Mario Kiala');
    t = r.body.data;
  });

  it('takes a reason per short line and prices the loss at cost per currency', async () => {
    const r = await api(wh).post(`/api/warehouse-transfers/${t.id}/receive`).send({
      notes: 'counted at the door',
      items: [
        { productId: usdProd.id, receivedQuantity: 7, reason: 'two boxes crushed in the truck' },
        { productId: kzProd.id, receivedQuantity: 6, reason: 'one box missing' },
      ],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const d = r.body.data;
    assert.equal(d.status, 'RECEIVED_WITH_DIFFERENCES');
    assert.equal(d.differences.length, 2);
    const usdDiff = d.differences.find((x) => String(x.productId) === String(usdProd.id));
    assert.equal(usdDiff.reason, 'two boxes crushed in the truck');
    assert.equal(usdDiff.quantity, 3);
    assert.deepEqual(d.lossValue, { usd: 15, kz: 4000 }, '3 x 5 USD and 4 x 1000 Kz, kept apart');
    assert.equal(d.driver, 'Mario Kiala');
  });

  it('leaves a found difference out of the loss value', async () => {
    const r = await api(admin).post(`/api/warehouse-transfers/${t.id}/differences/resolve`).send({
      productId: usdProd.id, resolution: 'FOUND', notes: 'found in the other truck',
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.data.lossValue, { usd: 0, kz: 4000 }, 'the found line no longer counts as lost');
  });
});
