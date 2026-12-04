const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');

// A return that has already paid money out, then cancelled: the money must stop counting
// everywhere (invoice net, customer balance, cashbox, sales report), not only when the
// cancelled return never had a refund.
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
const customerBalance = async () => (await seed.getCustomer(admin, cust.id)).balanceUsd;
const reportReturned = async () => (await api(admin).get('/api/reports/sales')).body.summary.returned;

describe('a cancelled return that had already refunded money', () => {
  it('refunds, then puts every figure back when the return is cancelled', async () => {
    const inv = await api(sales).post('/api/invoices').send({
      customerId: cust.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 5 }],
    });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    const invoice = inv.body.data;
    assert.equal(await customerBalance(), 30);
    const returnedBefore = await reportReturned();
    const boxBefore = await boxBalance();

    const r = await api(sales).post('/api/returns').send({
      invoiceId: invoice.id,
      items: [{ productId: prod.id, quantity: 2 }],
      refunds: [{ cashboxId: String(box._id), amount: 12 }],
      reason: 'damaged box',
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const ret = r.body.data;
    assert.deepEqual(ret.refunded, { usd: 12, kz: 0 });
    assert.equal(await boxBalance(), boxBefore - 12);
    // What the return does to the customer's debt is a separate question (a cash refund on an
    // unpaid credit invoice leaves the debt where it was); this test only pins the cancellation,
    // so it compares the debt before and after the cancel rather than asserting the mid value.
    const balanceAfterReturn = await customerBalance();
    const midInvoice = (await api(admin).get(`/api/invoices/${invoice.id}`)).body.data;
    assert.deepEqual(midInvoice.returned, { usd: 12, kz: 0 });
    const midReturned = await reportReturned();
    assert.equal(midReturned.usd, returnedBefore.usd + 12, 'a posted refunded return counts in the sales report');

    const cancelled = await api(admin).post(`/api/returns/${ret.id}/cancel`).send({ reason: 'wrong item' });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    assert.equal(cancelled.body.data.status, 'CANCELLED');

    assert.equal(await boxBalance(), boxBefore, 'the refunded money goes back into the cashbox');
    assert.equal(await customerBalance(), balanceAfterReturn, 'cancelling the return does not change the debt it never changed');
    const afterInvoice = (await api(admin).get(`/api/invoices/${invoice.id}`)).body.data;
    assert.deepEqual(afterInvoice.returned, { usd: 0, kz: 0 }, 'the invoice shows nothing returned');
    assert.deepEqual(afterInvoice.total, { usd: 30, kz: 0 });
    assert.deepEqual(afterInvoice.open, { usd: 30, kz: 0 });
    const afterReturned = await reportReturned();
    assert.deepEqual(afterReturned, returnedBefore, 'the sales report no longer counts the cancelled refund');

    const listed = (await api(admin).get('/api/returns')).body.data.find((x) => x.id === ret.id);
    assert.equal(listed.status, 'CANCELLED');
    assert.deepEqual(listed.refunded, { usd: 12, kz: 0 });
  });
});
