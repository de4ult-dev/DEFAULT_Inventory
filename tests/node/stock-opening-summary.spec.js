const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin, usdProd, kzProd;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  usdProd = await seed.product(admin, { name: 'OS Dollar', openingStock: 0, cost: 10, currency: 'USD' });
  kzProd = await seed.product(admin, { name: 'OS Kwanza', openingStock: 0, cost: 1000, currency: 'Kz' });
});
after(disconnect);

describe('opening stock document', () => {
  it('keeps the reference and summarises units and value per currency', async () => {
    const r = await api(admin).post('/api/stock-openings').send({
      reference: 'count-jan', status: 'POSTED',
      items: [{ productId: usdProd.id, quantity: 4, unitCost: 10 }, { productId: kzProd.id, quantity: 3, unitCost: 1000 }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const d = r.body.data;
    assert.equal(d.reference, 'count-jan');
    assert.deepEqual(d.summary, { units: 7, valueUsd: 40, valueKz: 3000 }, 'the two currencies stay apart');
    assert.ok(d.number, 'posting still takes a number');
  });

  it('carries the reference on a draft and takes an edit', async () => {
    const made = await api(admin).post('/api/stock-openings').send({
      status: 'DRAFT', reference: 'first count', items: [{ productId: usdProd.id, quantity: 2, unitCost: 10 }],
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal(made.body.data.reference, 'first count');
    assert.equal(made.body.data.summary.valueUsd, 20);
    const edited = await api(admin).put(`/api/stock-openings/${made.body.data.id}`).send({
      reference: 'second count', items: [{ productId: usdProd.id, quantity: 5, unitCost: 10 }],
    });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal(edited.body.data.reference, 'second count');
    assert.equal(edited.body.data.summary.units, 5);
    assert.equal(edited.body.data.summary.valueUsd, 50);
  });
});
