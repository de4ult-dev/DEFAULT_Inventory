const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin, usdIn, kzIn, usdOut;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  usdIn = await seed.product(admin, { name: 'PF Widget USD', openingStock: 10, cost: 5, currency: 'USD' });
  kzIn = await seed.product(admin, { name: 'PF Widget Kz', openingStock: 4, cost: 1000, currency: 'Kz' });
  usdOut = await seed.product(admin, { name: 'PF Widget Gone', openingStock: 0, cost: 7, currency: 'USD' });
});
after(disconnect);

const list = async (qs) => (await api(admin).get(`/api/products${qs}`)).body.data;

describe('products list filters', () => {
  it('filters by selling currency', async () => {
    const rows = await list('?currency=Kz');
    assert.ok(rows.length >= 1);
    assert.ok(rows.every((p) => p.currency === 'Kz'));
    assert.ok(rows.some((p) => p.id === kzIn.id));
    assert.ok(!rows.some((p) => p.id === usdIn.id));
  });

  it('filters by stock status', async () => {
    const out = await list('?stockStatus=out');
    assert.ok(out.some((p) => p.id === usdOut.id), 'the empty product is listed as out');
    assert.ok(!out.some((p) => p.id === usdIn.id));
    assert.ok(out.every((p) => p.stock === 0));

    const onHand = await list('?stockStatus=in');
    assert.ok(onHand.some((p) => p.id === usdIn.id));
    assert.ok(!onHand.some((p) => p.id === usdOut.id));
    assert.ok(onHand.every((p) => p.stock > 0));
  });

  it('keeps the older outOfStock flag working', async () => {
    const out = await list('?outOfStock=true');
    assert.ok(out.some((p) => p.id === usdOut.id));
    assert.ok(!out.some((p) => p.id === usdIn.id));
  });

  it('combines a search with the stock status', async () => {
    const rows = await list('?search=PF%20Widget&stockStatus=out');
    assert.equal(rows.length, 1, 'only the empty widget matches both');
    assert.equal(rows[0].id, usdOut.id);
  });

  it('carries the row stock value at cost', async () => {
    const rows = await list('?search=PF%20Widget%20USD');
    const row = rows.find((p) => p.id === usdIn.id);
    assert.equal(row.stockValue, 50, '10 units at cost 5');
    const empty = (await list('?search=PF%20Widget%20Gone'))[0];
    assert.equal(empty.stockValue, 0);
  });
});
