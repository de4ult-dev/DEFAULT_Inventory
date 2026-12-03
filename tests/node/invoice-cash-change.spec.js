// A quick cash sale: the customer hands over more than the total, the cashbox takes the total and the rest goes
// back as change. Change is not a payment and not a credit, and nothing is converted between currencies.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');

let sales, usd, kz, boxUsd, boxKz;
before(async () => {
  await connect();
  const admin = (await makeUser('SUPER_ADMIN')).token;
  sales = (await makeUser('SALES')).token;
  usd = await seed.product(admin, { currency: 'USD', cost: 2, prices: { cash: 5, credit: 5, wholesale: 5 }, openingStock: 50 });
  kz = await seed.product(admin, { currency: 'Kz', cost: 100, prices: { cash: 400, credit: 400, wholesale: 400 }, openingStock: 50 });
  boxUsd = await Cashbox.create({ name: 'Cash USD', currency: 'USD', balance: 100 });
  boxKz = await Cashbox.create({ name: 'Cash Kz', currency: 'Kz', balance: 10000 });
});
after(disconnect);

const sell = (body) => api(sales).post('/api/invoices').send({ type: 'CASH', isWalkIn: true, ...body });

describe('cash sale with change', () => {
  it('the amount received is kept, the change is what goes back, the cashbox takes only the total', async () => {
    const before = (await api(sales).get(`/api/cashboxes/${boxUsd._id}`)).body.data.balance;
    const r = await sell({ items: [{ productId: usd.id, quantity: 1 }], payments: [{ cashboxId: String(boxUsd._id), amount: 10 }], amountReceived: { usd: 10, kz: 0 } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const d = r.body.data;
    assert.deepEqual(d.total, { usd: 5, kz: 0 });
    assert.deepEqual(d.collected, { usd: 5, kz: 0 });
    assert.deepEqual(d.open, { usd: 0, kz: 0 });
    assert.equal(d.status, 'Paid');
    assert.deepEqual(d.amountReceived, { usd: 10, kz: 0 });
    assert.deepEqual(d.change, { usd: 5, kz: 0 });
    const after = (await api(sales).get(`/api/cashboxes/${boxUsd._id}`)).body.data.balance;
    assert.equal(after - before, 5, 'only the total went into the cashbox, not the 10 the customer handed over');
    // what is stored is what the page and the print read back
    const one = (await api(sales).get(`/api/invoices/${d.id}`)).body.data;
    assert.deepEqual(one.change, { usd: 5, kz: 0 });
    assert.deepEqual(one.amountReceived, { usd: 10, kz: 0 });
  });

  it('paying the exact total still works and has no change', async () => {
    const r = await sell({ items: [{ productId: usd.id, quantity: 2 }], payments: [{ cashboxId: String(boxUsd._id), amount: 10 }] });
    assert.equal(r.status, 201);
    assert.deepEqual(r.body.data.change, { usd: 0, kz: 0 });
    assert.deepEqual(r.body.data.amountReceived, { usd: 0, kz: 0 });
  });

  it('Kz sale with Kz change', async () => {
    const r = await sell({ items: [{ productId: kz.id, quantity: 2 }], payments: [{ cashboxId: String(boxKz._id), amount: 1000 }], amountReceived: { usd: 0, kz: 1000 } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.data.change, { usd: 0, kz: 200 });
    assert.deepEqual(r.body.data.amountReceived, { usd: 0, kz: 1000 });
  });

  it('less than the total is refused', async () => {
    const r = await sell({ items: [{ productId: usd.id, quantity: 1 }], payments: [{ cashboxId: String(boxUsd._id), amount: 4 }], amountReceived: { usd: 4 } });
    assert.equal(r.status, 400);
    assert.match(r.body.message, /less than the total/);
  });

  it('two currencies at once, or the other currency, is refused (nothing is converted)', async () => {
    const both = await sell({ items: [{ productId: usd.id, quantity: 1 }], payments: [{ cashboxId: String(boxUsd._id), amount: 5 }], amountReceived: { usd: 5, kz: 5 } });
    assert.equal(both.status, 400);
    assert.match(both.body.message, /one currency only/);
    const wrong = await sell({ items: [{ productId: kz.id, quantity: 1 }], payments: [{ cashboxId: String(boxKz._id), amount: 400 }], amountReceived: { usd: 10 } });
    assert.equal(wrong.status, 400);
    assert.match(wrong.body.message, /invoice's currency/);
  });

  it('a bad shape, or two cashboxes, is refused', async () => {
    assert.equal((await sell({ items: [{ productId: usd.id, quantity: 1 }], payments: [{ cashboxId: String(boxUsd._id), amount: 5 }], amountReceived: 'ten' })).status, 400);
    assert.equal((await sell({ items: [{ productId: usd.id, quantity: 1 }], payments: [{ cashboxId: String(boxUsd._id), amount: 5 }], amountReceived: { usd: -1 } })).status, 400);
    const two = await sell({
      items: [{ productId: usd.id, quantity: 1 }],
      payments: [{ cashboxId: String(boxUsd._id), amount: 3 }, { cashboxId: String(boxUsd._id), amount: 2 }],
      amountReceived: { usd: 5 },
    });
    assert.equal(two.status, 400);
    assert.match(two.body.message, /one payment into one cashbox/);
  });
});
