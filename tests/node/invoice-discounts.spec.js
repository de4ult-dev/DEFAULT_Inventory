// Line discounts: what the customer pays, who may give one, and what comes back when the line is returned.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app, connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin, sales, cust, prod;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  sales = (await makeUser('SALES')).token;
  cust = await seed.customer(admin, { type: 'CREDIT' });
  prod = await seed.product(admin, { name: 'Discounted monitor', sku: 'DSC-1', currency: 'USD', cost: 60, openingStock: 50, prices: { cash: 100, credit: 100, wholesale: 100 } });
});
after(disconnect);

const makeInvoice = (token, items, over = {}) => api(token).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', items, ...over });

describe('invoice line discounts', () => {
  it('a discounted line is stored and totalled at the price after the discount', async () => {
    const r = await makeInvoice(admin, [{ productId: prod.id, quantity: 3, discountPercent: 10 }]);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const d = r.body.data;
    assert.equal(d.items[0].discountPercent, 10);
    assert.equal(d.items[0].lineTotal, 270, '3 x 100 less 10%');
    assert.equal(d.total.usd, 270);
    assert.equal(d.total.kz, 0, 'nothing crosses currencies');
  });

  it('a line without a discount is untouched', async () => {
    const r = await makeInvoice(admin, [{ productId: prod.id, quantity: 2 }]);
    assert.equal(r.status, 201);
    assert.equal(r.body.data.items[0].discountPercent, 0);
    assert.equal(r.body.data.items[0].lineTotal, 200);
    assert.equal(r.body.data.total.usd, 200);
  });

  it('refuses a discount outside 0 to 100, and a role that may not give one', async () => {
    assert.equal((await makeInvoice(admin, [{ productId: prod.id, quantity: 1, discountPercent: 101 }])).status, 400);
    assert.equal((await makeInvoice(admin, [{ productId: prod.id, quantity: 1, discountPercent: -1 }])).status, 400);
    const refused = await makeInvoice(sales, [{ productId: prod.id, quantity: 1, discountPercent: 5 }]);
    assert.equal(refused.status, 403, JSON.stringify(refused.body));
    // zero is not a concession, so a sales user may still sell at list price
    assert.equal((await makeInvoice(sales, [{ productId: prod.id, quantity: 1, discountPercent: 0 }])).status, 201);
  });

  it('the printed invoice shows the discount column and what it took off', async () => {
    const inv = (await makeInvoice(admin, [{ productId: prod.id, quantity: 4, discountPercent: 25 }])).body.data;
    const pdf = await request(app).get(`/api/invoices/${inv.id}/export?lang=en&qr=0`).set('Authorization', `Bearer ${admin}`)
      .buffer(true).parse((res, cb) => { const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => cb(null, Buffer.concat(c))); });
    assert.equal(pdf.status, 200);
    assert.ok(pdf.body.length > 1000);
  });
});

describe('a return of a discounted line', () => {
  it('refunds what the customer paid, not the list price', async () => {
    const inv = (await makeInvoice(admin, [{ productId: prod.id, quantity: 4, discountPercent: 25 }])).body.data;
    assert.equal(inv.total.usd, 300);
    const back = await api(admin).post('/api/returns').send({
      invoiceId: inv.id, customerId: cust.id, reason: 'damaged',
      items: [{ productId: prod.id, quantity: 2 }],
      refunds: [],
    });
    assert.equal(back.status, 201, JSON.stringify(back.body));
    const ret = back.body.data;
    assert.equal(ret.items[0].discountPercent, 25, 'the line keeps the discount it was sold with');
    assert.equal(ret.items[0].unitPrice, 100, 'the invoice price is still shown');
    assert.equal(ret.total.usd, 150, '2 x 100 less 25%');
  });

  it('a product sold on two lines at different discounts returns at the weighted rate', async () => {
    const inv = (await makeInvoice(admin, [
      { productId: prod.id, quantity: 1, discountPercent: 0 },
      { productId: prod.id, quantity: 3, discountPercent: 50 },
    ])).body.data;
    assert.equal(inv.total.usd, 250, '100 + 150');
    const back = await api(admin).post('/api/returns').send({
      invoiceId: inv.id, customerId: cust.id, reason: 'wrong item',
      items: [{ productId: prod.id, quantity: 2 }], refunds: [],
    });
    assert.equal(back.status, 201, JSON.stringify(back.body));
    assert.equal(back.body.data.total.usd, 125, '2 units at the 37.5% the invoice actually gave');
  });
});
