const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');

// A cash refund hands money back, so the debt it was paid against has to come down with it:
// the customer must owe what the invoice still shows, no more.
let admin, sales, cust, prod, box;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  sales = (await makeUser('SALES')).token;
  cust = await seed.customer(admin, { type: 'CREDIT' });
  prod = await seed.product(admin, { openingStock: 40, prices: { cash: 5, credit: 6, wholesale: 4 } });
  box = await Cashbox.create({ name: 'Refund box', currency: 'USD', balance: 500 });
});
after(disconnect);

const boxBalance = async () => (await Cashbox.findById(box._id)).balance;
const bal = async () => (await seed.getCustomer(admin, cust.id)).balanceUsd;

describe('a cash refund on an unpaid credit invoice', () => {
  it('lowers the customer debt by the refund, matching the invoice', async () => {
    const inv = await api(sales).post('/api/invoices').send({
      customerId: cust.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 5 }],
    });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    assert.equal(await bal(), 30, 'a 5 x 6 credit invoice puts the customer 30 in debt');

    const r = await api(sales).post('/api/returns').send({
      invoiceId: inv.body.data.id,
      items: [{ productId: prod.id, quantity: 2 }],
      refunds: [{ cashboxId: String(box._id), amount: 12 }],
      reason: 'not needed',
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.data.refunded, { usd: 12, kz: 0 });
    assert.deepEqual(r.body.data.credited, { usd: 0, kz: 0 });

    const inv2 = (await api(admin).get(`/api/invoices/${inv.body.data.id}`)).body.data;
    assert.deepEqual(inv2.total, { usd: 18, kz: 0 });
    assert.deepEqual(inv2.open, { usd: 18, kz: 0 });
    assert.equal(await bal(), 18, 'the customer owes exactly what the invoice still shows');
    assert.equal(await boxBalance(), 488, 'and the 12 did leave the cashbox');
  });

  it('a refund smaller than the return leaves the rest credited', async () => {
    const c = await seed.customer(admin, { type: 'CREDIT' });
    const inv = await api(sales).post('/api/invoices').send({
      customerId: c.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 5 }],
    });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    assert.equal((await seed.getCustomer(admin, c.id)).balanceUsd, 30);

    const r = await api(sales).post('/api/returns').send({
      invoiceId: inv.body.data.id,
      items: [{ productId: prod.id, quantity: 2 }],
      refunds: [{ cashboxId: String(box._id), amount: 5 }],
      reason: 'partial refund',
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.data.total, { usd: 12, kz: 0 });
    assert.deepEqual(r.body.data.refunded, { usd: 5, kz: 0 });
    assert.deepEqual(r.body.data.credited, { usd: 7, kz: 0 });
    assert.equal((await seed.getCustomer(admin, c.id)).balanceUsd, 18, 'debt drops by the whole return, refund and credit alike');
  });
});
