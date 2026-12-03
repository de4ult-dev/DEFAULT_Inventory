const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin, def, w2, prod;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  w2 = (await api(admin).post('/api/warehouses').send({ name: 'PD Luanda' })).body.data;
  def = (await api(admin).get('/api/warehouses')).body.data.find((w) => w.isDefault);
  const r = await api(admin).post('/api/products').send({
    name: 'PD Widget', sku: 'PD-WDG-1', currency: 'USD', cost: 5, prices: { cash: 9 }, minStock: 3,
    openingStockByWarehouse: [{ warehouseId: def.id, quantity: 10 }, { warehouseId: w2.id, quantity: 4 }],
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  prod = r.body.data;
});
after(disconnect);

describe('product detail', () => {
  it('shows the stock by location with the main warehouse holding the rest', async () => {
    const d = (await api(admin).get(`/api/products/${prod.id}`)).body.data;
    assert.equal(d.stockByWarehouse.totalAvailable, 14);
    const main = d.stockByWarehouse.warehouses.find((w) => w.warehouseId === def.id);
    const other = d.stockByWarehouse.warehouses.find((w) => w.warehouseId === w2.id);
    assert.equal(main.available, 10);
    assert.equal(other.available, 4);
    assert.equal(d.minStock, 3, 'the minimum is on the detail');
  });

  it('returns the ledger with warehouse, user and running balance', async () => {
    const cust = await seed.customer(admin, { name: 'PD Buyer' });
    const inv = await api(admin).post('/api/invoices').send({ customerId: cust.id, type: 'CASH', items: [{ productId: prod.id, quantity: 2 }] });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));

    const sales = (await api(admin).get(`/api/products/${prod.id}/ledger?kind=sales`)).body.data;
    assert.equal(sales.kind, 'sales');
    assert.equal(sales.moves.length, 1, 'one sale of this product');
    const row = sales.moves[0];
    assert.equal(row.direction, 'OUT');
    assert.equal(row.quantity, 2);
    assert.equal(row.warehouseName, def.name);
    assert.ok(row.userName, 'the person who did it is named');
    assert.equal(row.balance, 12, 'fourteen less two');
  });

  it('keeps purchases apart from sales', async () => {
    const buys = (await api(admin).get(`/api/products/${prod.id}/ledger?kind=purchases`)).body.data;
    assert.equal(buys.moves.length, 0, 'nothing was bought');
    const all = (await api(admin).get(`/api/products/${prod.id}/ledger`)).body.data;
    assert.ok(all.moves.length >= 3, 'every movement is there by default');
    assert.equal(all.moves[0].balance >= 0, true);
  });

  it('refuses an unknown kind', async () => {
    const r = await api(admin).get(`/api/products/${prod.id}/ledger?kind=nonsense`);
    assert.equal(r.status, 400);
  });
});
