const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin, def, w2, usdProd, kzProd;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  w2 = (await api(admin).post('/api/warehouses').send({ name: 'IR Luanda' })).body.data;
  def = (await api(admin).get('/api/warehouses')).body.data.find((w) => w.isDefault);
  const a = await api(admin).post('/api/products').send({
    name: 'IR Dollar', sku: 'IR-USD-1', currency: 'USD', cost: 5, prices: { cash: 9 },
    openingStockByWarehouse: [{ warehouseId: def.id, quantity: 6 }, { warehouseId: w2.id, quantity: 4 }],
  });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  usdProd = a.body.data;
  const b = await api(admin).post('/api/products').send({
    name: 'IR Kwanza', sku: 'IR-KZ-1', currency: 'Kz', cost: 1000, prices: { cash: 1500 }, openingStock: 3,
  });
  assert.equal(b.status, 201, JSON.stringify(b.body));
  kzProd = b.body.data;
});
after(disconnect);

describe('inventory at cost report', () => {
  it('lists one row per product per warehouse with its value at cost', async () => {
    const r = (await api(admin).get('/api/reports/inventory-valuation')).body;
    const usdRows = r.rows.filter((x) => x.productId === usdProd.id);
    assert.equal(usdRows.length, 2, 'the product sits in two warehouses');
    const main = usdRows.find((x) => x.warehouseId === def.id);
    const other = usdRows.find((x) => x.warehouseId === w2.id);
    assert.equal(main.quantity, 6);
    assert.equal(main.value, 30, '6 x 5');
    assert.equal(other.quantity, 4);
    assert.equal(other.value, 20);
    assert.equal(main.warehouseName, def.name);
  });

  it('keeps the totals per currency', async () => {
    const r = (await api(admin).get('/api/reports/inventory-valuation')).body;
    assert.equal(r.totals.usd, 50, 'ten dollars-worth of stock at cost 5');
    assert.equal(r.totals.kz, 3000, 'three at 1000, never added to the USD');
    assert.ok(r.productsCount >= 2);
  });

  it('filters by warehouse, currency and category', async () => {
    const only = (await api(admin).get(`/api/reports/inventory-valuation?warehouseId=${w2.id}`)).body;
    assert.ok(only.rows.every((x) => x.warehouseId === w2.id));
    assert.equal(only.rows.length, 1);
    const kz = (await api(admin).get('/api/reports/inventory-valuation?currency=Kz')).body;
    assert.ok(kz.rows.every((x) => x.currency === 'Kz'));
    assert.equal(kz.totals.usd, 0);
    const bad = await api(admin).get('/api/reports/inventory-valuation?warehouseId=nonsense');
    assert.equal(bad.status, 400);
  });

  it('prints the rows on the PDF', async () => {
    const r = await api(admin).get('/api/reports/inventory-valuation/export?format=pdf');
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-type'], 'application/pdf');
  });
});
