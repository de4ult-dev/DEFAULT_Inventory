const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Invoice = require('../../src/modules/invoices/invoice');

let admin, invId;
const DAY = 86400000;
const tomorrow = () => new Date(Date.now() + DAY);
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  const cust = await seed.customer(admin, { name: 'DF Future' });
  const prod = await seed.product(admin, { openingStock: 10, prices: { cash: 100, credit: 100, wholesale: 100 } });
  const inv = await api(admin).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 2 }] });
  assert.equal(inv.status, 201, JSON.stringify(inv.body));
  invId = inv.body.data.id;
  await Invoice.updateOne({ _id: invId }, { date: tomorrow() });
});
after(disconnect);

const dash = async (qs) => (await api(admin).get(`/api/dashboard${qs}`)).json;

describe('dashboard future only period', () => {
  it('accepts FUTURE and reports a window that starts tomorrow', async () => {
    const r = await api(admin).get('/api/dashboard?period=FUTURE');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const d = r.body.data;
    assert.equal(d.period, 'FUTURE');
    const from = new Date(d.range.from);
    assert.ok(from > new Date(), 'the window starts after today');
    assert.equal(d.chart.length, 6, 'six monthly buckets');
  });

  it('counts a document dated tomorrow, and leaves it out of today', async () => {
    const future = (await api(admin).get('/api/dashboard?period=FUTURE')).body.data;
    const usd = future.chart.reduce((s, b) => s + b.usd, 0);
    assert.ok(usd >= 200, `the future invoice is in the future chart (got ${usd})`);
    assert.ok(future.recentActivity.some((a) => a.reference && String(a.reference).includes('INV')), 'the feed has rows');
    const today = (await api(admin).get('/api/dashboard?period=TODAY')).body.data;
    const todayUsd = today.chart.reduce((s, b) => s + b.usd, 0);
    assert.ok(todayUsd < usd, 'today does not carry the future invoice');
  });

  it('keeps the currencies apart in the future view', async () => {
    const d = (await api(admin).get('/api/dashboard?period=FUTURE')).body.data;
    for (const b of d.chart) {
      assert.equal(typeof b.usd, 'number');
      assert.equal(typeof b.kz, 'number');
    }
    assert.equal(d.stats.totalRevenue.kz, 0, 'no Kz invented');
  });
});
