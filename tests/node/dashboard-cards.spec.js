const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');

let admin, cust, prod, box;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  cust = await seed.customer(admin, { type: 'CREDIT' });
  prod = await seed.product(admin, { openingStock: 10, cost: 5, currency: 'USD', prices: { cash: 9, credit: 9, wholesale: 9 } });
  box = await Cashbox.create({ name: 'Cards USD box', currency: 'USD', balance: 0 });
  const inv = await api(admin).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 2 }] });
  assert.equal(inv.status, 201, JSON.stringify(inv.body));
  const col = await api(admin).post('/api/collections').send({ customerId: cust.id, cashboxId: String(box._id), amount: 5 });
  assert.equal(col.status, 201, JSON.stringify(col.body));
});
after(disconnect);

describe('dashboard cards and activity', () => {
  it('returns the six cards of the frame, each currency apart', async () => {
    const r = await api(admin).get('/api/dashboard?period=TODAY');
    assert.equal(r.status, 200);
    const c = r.body.data.cards;
    for (const k of ['sales', 'collections', 'customerBalances', 'supplierBalances', 'inventoryValueAtCost', 'cashboxBalances']) {
      assert.ok(c[k], `${k} is on the response`);
      assert.equal(typeof c[k].usd, 'number');
      assert.equal(typeof c[k].kz, 'number');
    }
    assert.equal(c.sales.usd, 18);          // 2 x 9
    assert.equal(c.collections.usd, 5);
    assert.equal(c.customerBalances.usd, 13); // 18 - 5
    assert.equal(c.inventoryValueAtCost.usd, 40); // 8 left x 5
    assert.equal(c.cashboxBalances.usd, 5);
    assert.equal(c.sales.kz, 0, 'nothing is invented in the other currency');
  });

  it('mixes invoices and collections in recent activity', async () => {
    const r = await api(admin).get('/api/dashboard?period=TODAY');
    const types = r.body.data.recentActivity.map((x) => x.type);
    assert.ok(types.includes('SALES_INVOICE'));
    assert.ok(types.includes('COLLECTION'));
    for (const row of r.body.data.recentActivity) {
      assert.ok(row.reference);
      assert.equal(typeof row.amount.usd, 'number');
      assert.equal(typeof row.amount.kz, 'number');
    }
  });
});
