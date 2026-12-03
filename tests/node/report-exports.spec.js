const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  const cust = await seed.customer(admin, { name: 'RX Buyer' });
  const prod = await seed.product(admin, { openingStock: 10, cost: 4, prices: { cash: 9, credit: 9, wholesale: 9 } });
  const inv = await api(admin).post('/api/invoices').send({ customerId: cust.id, type: 'CASH', items: [{ productId: prod.id, quantity: 1 }] });
  assert.equal(inv.status, 201, JSON.stringify(inv.body));
});
after(disconnect);

describe('report exports', () => {
  it('gives every card an export path in the catalog', async () => {
    const rows = (await api(admin).get('/api/reports')).body.data;
    for (const card of rows) {
      assert.ok(card.exportPath, `${card.key} has no export`);
      assert.match(card.exportPath, /^\/api\/.+\/export$/);
    }
  });

  for (const [name, path] of [
    ['sales', '/api/reports/sales/export'],
    ['expenses', '/api/reports/expenses/export'],
    ['party balances', '/api/reports/party-balances/export'],
    ['inventory valuation', '/api/reports/inventory-valuation/export'],
    ['cashbox movements', '/api/reports/cashbox-movements/export'],
  ]) {
    it(`prints the ${name} report as a PDF`, async () => {
      const r = await api(admin).get(`${path}?format=pdf`);
      assert.equal(r.status, 200, `${name}: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
      assert.equal(r.headers['content-type'], 'application/pdf');
    });
  }

  it('prints the same report as a spreadsheet', async () => {
    const r = await api(admin).get('/api/reports/sales/export?format=xlsx');
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
    assert.match(String(r.headers['content-type']), /spreadsheet/);
  });
});
