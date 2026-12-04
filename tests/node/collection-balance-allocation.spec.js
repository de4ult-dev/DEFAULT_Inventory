const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

// A payment taken on the balance has to settle real invoices, oldest first, or the customer page
// shows a balance of zero next to invoices that still look unpaid.
let admin, sales, prod;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  sales = (await makeUser('SALES')).token;
  prod = await seed.product(admin, { openingStock: 500, prices: { cash: 5, credit: 6, wholesale: 4 } });
});
after(disconnect);

// Every test gets its own customer, so a payment in one test cannot hide a bug in the next.
let cust;
const freshCustomer = async () => {
  cust = await seed.customer(admin, { type: 'CREDIT' });
  return cust;
};

const invoice = async (quantity) => {
  const r = await api(sales).post('/api/invoices').send({
    customerId: cust.id, type: 'CREDIT', items: [{ productId: prod.id, quantity }],
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.data;
};
const pay = (amount, mode = 'CUSTOMER_BALANCE', extra = {}) => api(sales).post('/api/collections').send({
  customerId: cust.id, cashboxId: extra.cashboxId, amount, applyMode: mode, ...extra,
});
const boxId = async () => {
  const r = await api(admin).post('/api/cashboxes').send({ name: `Till ${Math.random().toString(36).slice(2, 7)}`, currency: 'USD', openingBalance: 0 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.data.id;
};
const inv = async (id) => (await api(admin).get(`/api/invoices/${id}`)).body.data;
const balance = async () => (await seed.getCustomer(admin, cust.id)).balanceUsd;

describe('a balance payment settles the oldest open invoices', () => {
  it('takes the oldest first and leaves the newer one partly open', async () => {
    await freshCustomer();
    const box = await boxId();
    const first = await invoice(10);   // 60
    const second = await invoice(20);  // 120
    assert.equal(await balance(), 180);

    const r = await pay(80, 'CUSTOMER_BALANCE', { cashboxId: box });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.applyMode, 'CUSTOMER_BALANCE');
    assert.equal(r.body.data.allocations.length, 2, 'the payment is spread over two invoices');

    const a = await inv(first.id);
    const b = await inv(second.id);
    assert.deepEqual(a.open, { usd: 0, kz: 0 });
    assert.equal(a.status, 'Paid');
    assert.deepEqual(b.open, { usd: 100, kz: 0 });
    assert.equal(b.status, 'Partial');
    assert.equal(await balance(), 100, 'the balance agrees with the invoices');
  });

  it('cancelling the collection puts the money back on the invoices it settled', async () => {
    await freshCustomer();
    const box = await boxId();
    const only = await invoice(5); // 30
    const before = await balance();
    const r = await pay(30, 'CUSTOMER_BALANCE', { cashboxId: box });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const paid = await inv(only.id);
    assert.deepEqual(paid.open, { usd: 0, kz: 0 });
    assert.equal(paid.status, 'Paid');
    assert.equal(await balance(), before - 30);

    const c = await api(admin).post(`/api/collections/${r.body.data.id}/cancel`).send({ reason: 'wrong customer' });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    const after = await inv(only.id);
    assert.deepEqual(after.open, { usd: 30, kz: 0 }, 'the invoice is open again');
    assert.equal(after.status, 'Unpaid');
    assert.equal(await balance(), before, 'and the customer owes it again');
  });

  it('an overpayment is kept as credit, not spread over invoices', async () => {
    await freshCustomer();
    const box = await boxId();
    const only = await invoice(5); // 30
    const r = await pay(50, 'CUSTOMER_BALANCE', { cashboxId: box });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.ok(r.body.data.overpayment, 'the extra 20 is reported as an overpayment');
    const settled = await inv(only.id);
    assert.deepEqual(settled.open, { usd: 0, kz: 0 }, 'only the debt was taken off the invoice');
    const customer = await seed.getCustomer(admin, cust.id);
    assert.equal(customer.balanceUsd, 0);
    assert.equal(customer.creditUsd, 20, 'the extra sits as credit');
  });
});
