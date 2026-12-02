const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');

let admin, mgr, sales, wh, cust, prod, boxUsd;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  sales = (await makeUser('SALES')).token;
  wh = (await makeUser('WAREHOUSE')).token;
  cust = await seed.customer(admin, { type: 'CREDIT' });
  prod = await seed.product(admin, { openingStock: 50, prices: { cash: 5, credit: 6, wholesale: 4 } });
  boxUsd = await Cashbox.create({ name: 'USD box', currency: 'USD', balance: 0 });
});
after(disconnect);

const stock = async () => (await seed.getProduct(admin, prod.id)).stock;
const bal = async () => (await seed.getCustomer(admin, cust.id)).balanceUsd;
const box = async () => (await Cashbox.findById(boxUsd._id)).balance;
const line = (over = {}) => ({ productId: prod.id, quantity: 2, ...over });

describe('invoices: create and read', () => {
  it('requires login; warehouse cannot create', async () => {
    assert.equal((await api().get('/api/invoices')).status, 401);
    assert.equal((await api(wh).post('/api/invoices').send({ items: [line()] })).status, 403);
  });
  it('validates the body', async () => {
    assert.equal((await api(sales).post('/api/invoices').send({ items: [] })).status, 400);
    assert.equal((await api(sales).post('/api/invoices').send({ items: [line({ quantity: 0 })] })).status, 400);
    assert.equal((await api(sales).post('/api/invoices').send({ customerId: 'x', items: [line()] })).status, 400);
  });
  it('walk-in cash sale: paid in full, per-currency shape, cashbox goes up', async () => {
    const r = await api(sales).post('/api/invoices').send({
      type: 'CASH', items: [line()], payments: [{ cashboxId: String(boxUsd._id), amount: 10 }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const d = r.body.data;
    assert.equal(d.status, 'Paid');
    assert.equal(d.walkIn, true);
    assert.deepEqual(d.total, { usd: 10, kz: 0 });
    assert.deepEqual(d.open, { usd: 0, kz: 0 });
    assert.equal(d.items.length, 1);
    assert.equal(d.payments.length, 1);
    assert.equal(await box(), 10);
    assert.equal(await stock(), 48);
  });
  it('walk-in sale that is not fully paid is refused', async () => {
    assert.equal((await api(sales).post('/api/invoices').send({ items: [line()] })).status, 400);
    assert.equal(await stock(), 48);
  });
  it('a custom price is role-only', async () => {
    assert.equal((await api(sales).post('/api/invoices').send({
      customerId: cust.id, type: 'CREDIT', items: [line({ unitPrice: 1 })] })).status, 403);
    const r = await api(mgr).post('/api/invoices').send({
      customerId: cust.id, type: 'CREDIT', items: [line({ unitPrice: 1 })] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.total.usd, 2);
    assert.equal(await bal(), 2);
  });
  it('list, filters, detail, 404 and bad id', async () => {
    const all = await api(admin).get('/api/invoices');
    assert.equal(all.body.total, 2);
    assert.equal((await api(admin).get('/api/invoices?status=paid')).body.total, 1);
    assert.equal((await api(admin).get('/api/invoices?status=unpaid')).body.total, 1);
    assert.equal((await api(admin).get(`/api/invoices?customerId=${cust.id}`)).body.total, 1);
    const id = all.body.data[0].id;
    assert.equal((await api(admin).get(`/api/invoices/${id}`)).body.data.id, id);
    assert.equal((await api(admin).get('/api/invoices/64b000000000000000000000')).status, 404);
    assert.equal((await api(admin).get('/api/invoices/bad')).status, 400);
  });
});

describe('invoices: cancel', () => {
  it('only SUPER_ADMIN and MANAGER can cancel', async () => {
    const id = (await api(admin).get('/api/invoices?status=unpaid')).body.data[0].id;
    assert.equal((await api(sales).post(`/api/invoices/${id}/cancel`).send({})).status, 403);
  });
  it('cancel an unpaid credit invoice: stock back, balance back, refused twice', async () => {
    const id = (await api(admin).get('/api/invoices?status=unpaid')).body.data[0].id;
    const s0 = await stock();
    const r = await api(mgr).post(`/api/invoices/${id}/cancel`).send({ reason: 'wrong customer' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'Cancelled');
    assert.equal(r.body.data.cancelReason, 'wrong customer');
    assert.deepEqual(r.body.data.open, { usd: 0, kz: 0 });
    assert.equal(await stock(), s0 + 2);
    assert.equal(await bal(), 0);
    assert.equal((await api(mgr).post(`/api/invoices/${id}/cancel`).send({})).status, 400);
  });
  it('cancel a paid invoice: money goes back out of the cashbox', async () => {
    const id = (await api(admin).get('/api/invoices?status=paid')).body.data[0].id;
    assert.equal(await box(), 10);
    const r = await api(admin).post(`/api/invoices/${id}/cancel`).send({});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await box(), 0);
    assert.equal(await stock(), 50);
  });
  it('cancel a part-paid credit invoice: customer is left at zero', async () => {
    const c = await api(admin).post('/api/invoices').send({
      customerId: cust.id, type: 'CREDIT', items: [line({ quantity: 5 })],
      payments: [{ cashboxId: String(boxUsd._id), amount: 10 }],
    });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    assert.equal(c.body.data.status, 'Partial');
    assert.equal(await bal(), 20);
    assert.equal(await box(), 10);
    const r = await api(admin).post(`/api/invoices/${c.body.data.id}/cancel`).send({});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await bal(), 0);
    assert.equal(await box(), 0);
    assert.equal(await stock(), 50);
  });
  it('unknown and bad ids', async () => {
    assert.equal((await api(admin).post('/api/invoices/64b000000000000000000000/cancel').send({})).status, 404);
    assert.equal((await api(admin).post('/api/invoices/bad/cancel').send({})).status, 400);
  });
});
