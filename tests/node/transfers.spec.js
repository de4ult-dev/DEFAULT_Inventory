const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin, mgr, sales, wh, acc, cust, prod;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  sales = (await makeUser('SALES')).token;
  wh = (await makeUser('WAREHOUSE')).token;
  acc = (await makeUser('ACCOUNTANT')).token;
  cust = await seed.customer(admin, { type: 'CREDIT' });
  prod = await seed.product(admin, { openingStock: 20, prices: { cash: 5, credit: 6, wholesale: 4 } });
});
after(disconnect);

const stock = async () => (await seed.getProduct(admin, prod.id)).stock;
const bal = async (c = cust) => (await seed.getCustomer(admin, c.id)).balanceUsd;
const body = (over = {}) => ({ customerId: cust.id, productId: prod.id, quantity: 3, notes: 'for Joao', ...over });

let t;
describe('transfers: create (Pending)', () => {
  it('requires login; accountant cannot create', async () => {
    assert.equal((await api().get('/api/transfers')).status, 401);
    assert.equal((await api(acc).post('/api/transfers').send(body())).status, 403);
  });
  it('validates ids and quantity', async () => {
    assert.equal((await api(sales).post('/api/transfers').send(body({ customerId: 'x' }))).status, 400);
    assert.equal((await api(sales).post('/api/transfers').send(body({ productId: undefined }))).status, 400);
    assert.equal((await api(sales).post('/api/transfers').send(body({ quantity: 0 }))).status, 400);
  });
  it('starts Pending: no stock change, no invoice, no balance change', async () => {
    const r = await api(sales).post('/api/transfers').send(body());
    assert.equal(r.status, 201, JSON.stringify(r.body));
    t = r.body.data;
    assert.equal(t.status, 'Pending');
    assert.equal(t.from, 'Main Warehouse');
    assert.equal(t.to, cust.name);
    assert.equal(t.qty, 3);
    assert.equal(t.invoiceId, null);
    assert.equal(await stock(), 20);
    assert.equal(await bal(), 0);
  });
  it('a custom unit price is only allowed for SUPER_ADMIN and MANAGER', async () => {
    assert.equal((await api(sales).post('/api/transfers').send(body({ unitPrice: 1 }))).status, 403);
    assert.equal((await api(mgr).post('/api/transfers').send(body({ unitPrice: 7 }))).status, 201);
  });
  it('list and filters', async () => {
    assert.equal((await api(admin).get('/api/transfers?status=pending')).body.total, 2);
    assert.equal((await api(admin).get(`/api/transfers?customerId=${cust.id}`)).body.total, 2);
    assert.equal((await api(admin).get('/api/transfers?status=completed')).body.total, 0);
    assert.equal((await api(admin).get(`/api/transfers/${t.id}`)).body.data.ref, t.ref);
    assert.equal((await api(admin).get('/api/transfers/64b000000000000000000000')).status, 404);
    assert.equal((await api(admin).get('/api/transfers/bad')).status, 400);
  });
});

describe('transfers: complete and cancel', () => {
  it('complete: stock leaves, a CREDIT invoice is made, customer balance goes up by the credit price', async () => {
    const r = await api(wh).post(`/api/transfers/${t.id}/complete`).send({});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'Completed');
    assert.ok(r.body.data.invoiceNumber);
    assert.ok(r.body.invoice.number);
    assert.equal(await stock(), 17);
    assert.equal(await bal(), 18); // 3 x 6 (credit price)
  });
  it('the completed row is listed under the completed filter', async () => {
    const r = await api(admin).get('/api/transfers?status=completed');
    assert.equal(r.body.total, 1);
    assert.equal(r.body.data[0].ref, t.ref);
    assert.equal(r.body.data[0].status, 'Completed');
  });
  it('completing the same transfer twice is refused (no double invoice)', async () => {
    const r = await api(admin).post(`/api/transfers/${t.id}/complete`).send({});
    assert.ok(r.status >= 400 && r.status < 500, `status ${r.status}`);
    assert.equal(await stock(), 17);
    assert.equal(await bal(), 18);
  });
  it('only SUPER_ADMIN and MANAGER can cancel; cancelling undoes stock and balance', async () => {
    assert.equal((await api(wh).post(`/api/transfers/${t.id}/cancel`).send({})).status, 403);
    const r = await api(mgr).post(`/api/transfers/${t.id}/cancel`).send({ reason: 'mistake' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'Cancelled');
    assert.equal(await stock(), 20);
    assert.equal(await bal(), 0);
  });
  it('the cancelled row is listed under the cancelled filter', async () => {
    const r = await api(admin).get('/api/transfers?status=cancelled');
    assert.equal(r.body.total, 1);
    assert.equal(r.body.data[0].ref, t.ref);
    assert.equal(r.body.data[0].status, 'Cancelled');
  });
  it('cancelling a Pending transfer just closes it', async () => {
    const p = (await api(sales).post('/api/transfers').send(body())).body.data;
    const r = await api(admin).post(`/api/transfers/${p.id}/cancel`).send({});
    assert.equal(r.body.data.status, 'Cancelled');
    assert.equal(await stock(), 20);
    assert.ok((await api(admin).post(`/api/transfers/${p.id}/complete`).send({})).status >= 400);
  });
});

describe('transfers: limits', () => {
  it('not enough stock: complete is refused, transfer stays Pending', async () => {
    const p = (await api(sales).post('/api/transfers').send(body({ quantity: 500 }))).body.data;
    const r = await api(admin).post(`/api/transfers/${p.id}/complete`).send({});
    assert.ok(r.status >= 400 && r.status < 500, `status ${r.status}`);
    assert.equal((await api(admin).get(`/api/transfers/${p.id}`)).body.data.status, 'Pending');
    assert.equal(await stock(), 20);
  });
  it('credit limit is checked at completion', async () => {
    const c = await seed.customer(admin, { type: 'CREDIT', creditLimitUsd: '10' });
    const p = (await api(sales).post('/api/transfers').send(body({ customerId: c.id, quantity: 5 }))).body.data; // 5 x 6 = 30 > 10
    const r = await api(admin).post(`/api/transfers/${p.id}/complete`).send({});
    assert.ok(r.status >= 400 && r.status < 500, `status ${r.status}`);
    assert.equal((await api(admin).get(`/api/transfers/${p.id}`)).body.data.status, 'Pending');
    assert.equal(await bal(c), 0);
    assert.equal(await stock(), 20);
  });
});
