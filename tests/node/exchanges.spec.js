const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin, mgr, sales, wh, viewer, cust, outP, inP;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  sales = (await makeUser('SALES')).token;
  wh = (await makeUser('WAREHOUSE')).token;
  viewer = (await makeUser('VIEWER')).token;
  cust = await seed.customer(admin);
  outP = await seed.product(admin, { openingStock: 10 }); // we give this one
  inP = await seed.product(admin, { openingStock: 4 });  // customer returns this one
});
after(disconnect);

const stock = async (p) => (await seed.getProduct(admin, p.id)).stock;
const damaged = async (p) => (await seed.getProduct(admin, p.id)).damaged;
const body = (over = {}) => ({ customerId: cust.id, fromProductId: inP.id, toProductId: outP.id, quantity: 2, reason: 'Wrong size', ...over });

let ex;
describe('exchanges: create (Pending)', () => {
  it('requires login; viewer cannot create', async () => {
    assert.equal((await api().get('/api/exchanges')).status, 401);
    assert.equal((await api(viewer).post('/api/exchanges').send(body())).status, 403);
  });
  it('validates ids and quantity', async () => {
    assert.equal((await api(sales).post('/api/exchanges').send(body({ fromProductId: 'x' }))).status, 400);
    assert.equal((await api(sales).post('/api/exchanges').send(body({ toProductId: undefined }))).status, 400);
    assert.equal((await api(sales).post('/api/exchanges').send(body({ quantity: 0 }))).status, 400);
    assert.equal((await api(sales).post('/api/exchanges').send(body({ customerId: 'bad' }))).status, 400);
  });
  it('starts Pending and moves no stock, no balance, no invoice', async () => {
    const r = await api(sales).post('/api/exchanges').send(body());
    assert.equal(r.status, 201, JSON.stringify(r.body));
    ex = r.body.data;
    assert.equal(ex.status, 'Pending');
    assert.equal(ex.fromQty, 2);
    assert.equal(ex.toQty, 2);
    assert.equal(await stock(outP), 10);
    assert.equal(await stock(inP), 4);
    const c = await seed.getCustomer(admin, cust.id);
    assert.equal(c.balanceUsd, 0);
    assert.equal(c.balanceKz, 0);
  });
  it('list filters: pending / completed / search / customer', async () => {
    assert.equal((await api(admin).get('/api/exchanges?status=pending')).body.total, 1);
    assert.equal((await api(admin).get('/api/exchanges?status=completed')).body.total, 0);
    assert.equal((await api(admin).get('/api/exchanges?search=wrong')).body.total, 1);
    assert.equal((await api(admin).get(`/api/exchanges?customerId=${cust.id}`)).body.total, 1);
    assert.equal((await api(admin).get(`/api/exchanges/${ex.id}`)).body.data.reason, 'Wrong size');
    assert.equal((await api(admin).get('/api/exchanges/64b000000000000000000000')).status, 404);
  });
});

describe('exchanges: complete and cancel', () => {
  it('only SUPER_ADMIN, MANAGER, WAREHOUSE can complete', async () => {
    assert.equal((await api(sales).post(`/api/exchanges/${ex.id}/complete`).send({})).status, 403);
  });
  it('complete: given product leaves stock, returned product comes in, customer balance unchanged', async () => {
    const r = await api(wh).post(`/api/exchanges/${ex.id}/complete`).send({});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'Completed');
    assert.equal(await stock(outP), 8);
    assert.equal(await stock(inP), 6);
    assert.equal((await seed.getCustomer(admin, cust.id)).balanceUsd, 0);
  });
  it('completing twice is refused and stock does not move again', async () => {
    const r = await api(admin).post(`/api/exchanges/${ex.id}/complete`).send({});
    assert.ok(r.status >= 400 && r.status < 500, `status ${r.status}`);
    assert.equal(await stock(outP), 8);
  });
  it('only SUPER_ADMIN and MANAGER can cancel; cancelling a completed exchange restores stock', async () => {
    assert.equal((await api(wh).post(`/api/exchanges/${ex.id}/cancel`).send({})).status, 403);
    const r = await api(mgr).post(`/api/exchanges/${ex.id}/cancel`).send({ reason: 'undo' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'Cancelled');
    assert.equal(await stock(outP), 10);
    assert.equal(await stock(inP), 4);
  });
  it('cancelling a Pending exchange just closes it', async () => {
    const e = (await api(sales).post('/api/exchanges').send(body())).body.data;
    const r = await api(admin).post(`/api/exchanges/${e.id}/cancel`).send({ reason: 'no' });
    assert.equal(r.body.data.status, 'Cancelled');
    assert.equal(await stock(outP), 10);
    assert.equal(await stock(inP), 4);
    assert.ok((await api(admin).post(`/api/exchanges/${e.id}/complete`).send({})).status >= 400);
  });
});

describe('exchanges: edge cases', () => {
  it('not enough stock at completion: stays Pending, nothing moves', async () => {
    const e = (await api(sales).post('/api/exchanges').send(body({ quantity: 50 }))).body.data;
    assert.equal(e.status, 'Pending');
    const r = await api(admin).post(`/api/exchanges/${e.id}/complete`).send({});
    assert.ok(r.status >= 400 && r.status < 500, `status ${r.status}`);
    assert.equal((await api(admin).get(`/api/exchanges/${e.id}`)).body.data.status, 'Pending');
    assert.equal(await stock(outP), 10);
    await api(admin).post(`/api/exchanges/${e.id}/cancel`).send({});
  });
  it('defective returned unit goes to damaged stock, not sellable stock', async () => {
    const e = (await api(sales).post('/api/exchanges').send(body({ quantity: 1, fromBucket: 'DAMAGED' }))).body.data;
    assert.equal(e.fromBucket, 'DAMAGED');
    await api(admin).post(`/api/exchanges/${e.id}/complete`).send({});
    assert.equal(await damaged(inP), 1);
    assert.equal(await stock(inP), 4);
    assert.equal(await stock(outP), 9);
  });
  it('different currencies without an exchange rate are refused with a clear message', async () => {
    const kzP = await seed.product(admin, { currency: 'Kz', cost: 1000, prices: { cash: 1500 }, openingStock: 5 });
    const r = await api(sales).post('/api/exchanges').send(body({ toProductId: kzP.id, quantity: 1 }));
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.match(r.body.message, /exchange rate is required/i);
    const list = await api(admin).get('/api/exchanges?search=Wrong');
    assert.ok(!list.body.data.some((e) => e.toSku === kzP.sku), 'nothing must be saved');
  });
  it('different currencies with an explicit rate work', async () => {
    const kzP = await seed.product(admin, { currency: 'Kz', cost: 1000, prices: { cash: 1500 }, openingStock: 5 });
    const made = await api(sales).post('/api/exchanges').send(body({ toProductId: kzP.id, quantity: 1, exchangeRate: 900 }));
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const r = await api(admin).post(`/api/exchanges/${made.body.data.id}/complete`).send({});
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });
  it('immediate mode (status COMPLETED) moves stock right away', async () => {
    const before = await stock(outP);
    const r = await api(admin).post('/api/exchanges').send(body({ quantity: 1, status: 'COMPLETED' }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'Completed');
    assert.equal(await stock(outP), before - 1);
  });
});
