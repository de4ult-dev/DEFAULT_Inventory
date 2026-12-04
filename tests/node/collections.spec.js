const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');

let admin, mgr, acc, sales, wh, cust, prod, boxUsd, boxKz, inv;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  acc = (await makeUser('ACCOUNTANT')).token;
  sales = (await makeUser('SALES')).token;
  wh = (await makeUser('WAREHOUSE')).token;
  cust = await seed.customer(admin, { type: 'CREDIT' });
  prod = await seed.product(admin, { openingStock: 50, prices: { cash: 5, credit: 6, wholesale: 4 } });
  boxUsd = await Cashbox.create({ name: 'USD box', currency: 'USD', balance: 0 });
  boxKz = await Cashbox.create({ name: 'Kz box', currency: 'Kz', balance: 0 });
  const r = await api(sales).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 5 }] });
  inv = r.body.data; // 30 USD on credit
});
after(disconnect);

const bal = async () => (await seed.getCustomer(admin, cust.id));
const box = async (b) => (await Cashbox.findById(b._id)).balance;
const col = (t, body) => api(t).post('/api/collections').send(body);
const base = (over = {}) => ({ customerId: cust.id, cashboxId: String(boxUsd._id), amount: 10, ...over });
const invoice = async () => (await api(admin).get(`/api/invoices/${inv.id}`)).body.data;

let c1, c2;
describe('collections: create', () => {
  it('requires login; warehouse cannot create; validates', async () => {
    assert.equal((await api().get('/api/collections')).status, 401);
    assert.equal((await col(wh, base())).status, 403);
    assert.equal((await col(sales, base({ customerId: 'x' }))).status, 400);
    assert.equal((await col(sales, base({ cashboxId: 'x' }))).status, 400);
    assert.equal((await col(sales, base({ amount: 0 }))).status, 400);
    assert.equal((await col(sales, base({ applyMode: 'NOPE' }))).status, 400);
    assert.equal((await col(sales, base({ applyMode: 'SPECIFIC_INVOICES' }))).status, 400);
    assert.equal((await col(sales, base({ customerId: '64b000000000000000000000' }))).status, 404);
  });
  it('the cashbox decides the currency; a rate is only for settling in the other currency', async () => {
    for (const extra of [{ currency: 'Kz' }, { paymentCurrency: 'Kz' }]) {
      assert.equal((await col(sales, base(extra))).status, 400);
    }
    // Same currency as the debt: a rate is refused, because there is nothing to convert.
    assert.equal((await col(sales, base({ exchangeRate: 900 }))).status, 400);
    // Settling in another currency without a rate is refused: no silent rate.
    assert.equal((await col(sales, base({ debtCurrency: 'Kz' }))).status, 400);
    assert.equal((await col(sales, base({ debtCurrency: 'EUR' }))).status, 400);
    assert.equal((await col(sales, base({ debtCurrency: 'Kz', exchangeRate: 0 }))).status, 400);
    assert.equal(await box(boxUsd), 0);
  });
  it('a collection on the customer balance', async () => {
    assert.equal((await bal()).balanceUsd, 30);
    const r = await col(acc, base());
    assert.equal(r.status, 201, JSON.stringify(r.body));
    c1 = r.body.data;
    assert.match(c1.number, /^RCT-/);
    assert.equal(c1.amount, 10);
    assert.equal(c1.currency, 'USD');
    assert.equal(c1.status, 'Posted');
    assert.equal((await bal()).balanceUsd, 20);
    assert.equal(await box(boxUsd), 10);
  });
  it('paying in Kz never touches the USD debt', async () => {
    const r = await col(acc, base({ cashboxId: String(boxKz._id), amount: 1000 }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.currency, 'Kz');
    const c = await bal();
    assert.equal(c.balanceUsd, 20);
    assert.equal(c.creditKz, 1000);
    assert.equal(await box(boxKz), 1000);
    c2 = r.body.data;
  });
  it('allocate to a specific invoice', async () => {
    const r = await col(acc, base({ amount: 20, applyMode: 'SPECIFIC_INVOICES', allocations: [{ invoiceId: inv.id, amount: 20 }] }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.allocations[0].invoiceNumber, inv.number);
    const d = await invoice();
    // The 10 paid on account settled this invoice too, so all 30 of it is now collected.
    assert.deepEqual(d.collected, { usd: 30, kz: 0 });
    assert.deepEqual(d.open, { usd: 0, kz: 0 });
    assert.equal(d.status, 'Paid');
    assert.equal((await bal()).balanceUsd, 0);
    assert.equal(await box(boxUsd), 30);
    c1.alloc = r.body.data;
  });
  it('allocation over what the invoice still owes is refused', async () => {
    const r = await col(acc, base({ amount: 50, applyMode: 'SPECIFIC_INVOICES', allocations: [{ invoiceId: inv.id, amount: 50 }] }));
    assert.equal(r.status, 400);
    assert.equal(await box(boxUsd), 30);
  });
  it('an invoice paid through a collection cannot be cancelled until the collection is', async () => {
    assert.equal((await api(admin).post(`/api/invoices/${inv.id}/cancel`).send({})).status, 400);
  });
});

describe('collections: read and cancel', () => {
  it('list, filters, detail, bad ids', async () => {
    const all = await api(admin).get('/api/collections');
    assert.equal(all.body.total, 3);
    assert.equal((await api(admin).get('/api/collections?currency=Kz')).body.total, 1);
    assert.equal((await api(admin).get(`/api/collections?customerId=${cust.id}`)).body.total, 3);
    assert.equal((await api(admin).get(`/api/collections?search=${c1.number}`)).body.total, 1);
    assert.equal((await api(admin).get(`/api/collections/${c1.id}`)).body.data.number, c1.number);
    assert.equal((await api(admin).get('/api/collections/64b000000000000000000000')).status, 404);
    assert.equal((await api(admin).get('/api/collections/bad')).status, 400);
  });
  it('only SUPER_ADMIN, MANAGER and ACCOUNTANT cancel', async () => {
    assert.equal((await api(sales).post(`/api/collections/${c2.id}/cancel`).send({})).status, 403);
  });
  it('cancel the Kz collection: credit and cashbox go back', async () => {
    const r = await api(mgr).post(`/api/collections/${c2.id}/cancel`).send({ reason: 'typo' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'Cancelled');
    assert.equal((await bal()).creditKz, 0);
    assert.equal(await box(boxKz), 0);
    assert.equal((await api(mgr).post(`/api/collections/${c2.id}/cancel`).send({})).status, 400);
  });
  it('cancel the allocated collection: the invoice goes back to what the balance payment left', async () => {
    const r = await api(admin).post(`/api/collections/${c1.alloc.id}/cancel`).send({});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const d = await invoice();
    // Only the 10 paid on account is left against the invoice, and it is still settled by c1.
    assert.deepEqual(d.collected, { usd: 10, kz: 0 });
    assert.deepEqual(d.open, { usd: 20, kz: 0 });
    assert.equal(d.status, 'Partial');
    assert.equal((await bal()).balanceUsd, 20);
    assert.equal(await box(boxUsd), 10);
    assert.equal((await api(admin).get('/api/collections?status=cancelled')).body.total, 2);
  });
  it('the invoice cannot be cancelled while the balance collection still settles it', async () => {
    assert.equal((await api(admin).post(`/api/invoices/${inv.id}/cancel`).send({})).status, 400);
  });
  it('with that collection cancelled too the invoice cancels and the debt goes with it', async () => {
    const c = await api(admin).post(`/api/collections/${c1.id}/cancel`).send({ reason: 'customer never paid' });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    const open = await invoice();
    assert.deepEqual(open.open, { usd: 30, kz: 0 });
    assert.equal((await bal()).balanceUsd, 30);
    assert.equal(await box(boxUsd), 0);

    const r = await api(admin).post(`/api/invoices/${inv.id}/cancel`).send({});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const after = await bal();
    assert.equal(after.balanceUsd, 0, 'a cancelled invoice takes its debt with it');
    assert.equal(after.creditUsd, 0);
  });
});
