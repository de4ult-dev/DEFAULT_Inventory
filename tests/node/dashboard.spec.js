const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin, viewer, cust, prodA, prodB;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  viewer = (await makeUser('VIEWER')).token;
  cust = await seed.customer(admin, { type: 'CREDIT' });
  prodA = await seed.product(admin, { openingStock: 50, prices: { cash: 5, credit: 6, wholesale: 4 } });
  prodB = await seed.product(admin, { openingStock: 3, prices: { cash: 10, credit: 12, wholesale: 8 } });
});
after(disconnect);

const dash = async (q = '') => (await api(admin).get(`/api/dashboard${q}`)).body;

async function sell(product, quantity) {
  const t = (await api(admin).post('/api/transfers').send({ customerId: cust.id, productId: product.id, quantity })).body.data;
  const r = await api(admin).post(`/api/transfers/${t.id}/complete`).send({});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { transfer: t, invoice: r.body.invoice };
}

describe('dashboard: empty business', () => {
  it('requires login', async () => {
    assert.equal((await api().get('/api/dashboard')).status, 401);
  });
  it('any signed-in role can view it', async () => {
    assert.equal((await api(viewer).get('/api/dashboard')).status, 200);
  });
  it('all zeros for revenue, default period is 6M', async () => {
    const b = await dash();
    assert.equal(b.success, true);
    assert.equal(b.data.period, '6M');
    assert.equal(b.data.stats.totalRevenue.usd, 0);
    assert.equal(b.data.stats.totalRevenue.kz, 0);
    assert.equal(b.data.stats.activeCustomers.count, 1);
    assert.equal(b.data.stats.productsInStock.units, 53);
    assert.equal(b.data.stats.productsInStock.products, 2);
    assert.equal(b.data.stats.productsInStock.lowStock, 1); // prodB has 3 units
  });
  it('chart has the right number of points for each period', async () => {
    const counts = { '7D': 7, '1M': 30, '3M': 3, '6M': 6, '1Y': 12 };
    for (const [p, n] of Object.entries(counts)) {
      const b = await dash(`?period=${p}`);
      assert.equal(b.data.period, p);
      assert.equal(b.data.chart.length, n, `period ${p}`);
    }
  });
  it('an unknown period falls back to 6M', async () => {
    assert.equal((await dash('?period=banana')).data.period, '6M');
  });
});

describe('dashboard: after sales', () => {
  it('revenue, top products, recent invoices and pending amounts follow the invoices', async () => {
    await sell(prodA, 10); // 10 x 6 = 60
    await sell(prodB, 2);  // 2 x 12 = 24
    const b = await dash('?period=1M');
    assert.equal(b.data.stats.totalRevenue.usd, 84);
    assert.equal(b.data.stats.totalRevenue.kz, 0);
    const top = b.data.topProducts;
    assert.equal(top[0].productId, prodA.id);
    assert.equal(top[0].sold, 10);
    assert.equal(top[0].pct, 100);
    assert.equal(top[1].sold, 2);
    assert.ok(b.data.recentInvoices.length >= 2);
    assert.equal(b.data.recentInvoices[0].status, 'Unpaid');
    assert.equal(b.data.recentInvoices[0].customer, cust.name);
    // chart: today's bucket carries the revenue and the buckets add up
    const sum = b.data.chart.reduce((s, x) => s + x.usd, 0);
    assert.equal(Math.round(sum * 100) / 100, 84);
  });
  it('a cancelled transfer (cancelled invoice) is not counted as revenue', async () => {
    const { transfer } = await sell(prodA, 1); // +6
    assert.equal((await dash('?period=1M')).data.stats.totalRevenue.usd, 90);
    const r = await api(admin).post(`/api/transfers/${transfer.id}/cancel`).send({ reason: 'test' });
    assert.equal(r.status, 200);
    assert.equal((await dash('?period=1M')).data.stats.totalRevenue.usd, 84);
  });
  it('summary endpoint (financial summary) still answers', async () => {
    const r = await api(admin).get('/api/dashboard/summary');
    assert.equal(r.status, 200);
  });
});
