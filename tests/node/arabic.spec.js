const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const { codeFor } = require('../../src/shared/utils/errorCodes');

let admin, sales, prod, cust;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  sales = (await makeUser('SALES')).token;
  prod = await seed.product(admin, { name: 'Monitor', nameAr: 'شاشة', openingStock: 3, prices: { cash: 100, credit: 120, wholesale: 90 } });
  cust = await seed.customer(admin, { name: 'Ahmed Essam', nameAr: 'أحمد عصام', type: 'CREDIT', creditLimitUsd: '50' });
});
after(disconnect);

describe('Arabic names', () => {
  it('product: nameAr is saved, returned, edited and searched together with name', async () => {
    assert.equal(prod.nameAr, 'شاشة');
    assert.equal((await api(admin).get('/api/products?search=شاشة')).body.total, 1);
    assert.equal((await api(admin).get('/api/products?search=Monitor')).body.total, 1);
    const u = await api(admin).put(`/api/products/${prod.id}`).send({ nameAr: '  شاشة كمبيوتر  ' });
    assert.equal(u.status, 200, JSON.stringify(u.body));
    assert.equal(u.body.data.nameAr, 'شاشة كمبيوتر');
    assert.equal((await api(admin).get('/api/products?search=كمبيوتر')).body.total, 1);
    const none = await seed.product(admin, { name: 'Cable' });
    assert.equal(none.nameAr, '');
  });
  it('customer: nameAr is saved, returned, edited and searched together with name', async () => {
    assert.equal(cust.nameAr, 'أحمد عصام');
    assert.equal((await api(admin).get('/api/customers?search=عصام')).body.total, 1);
    assert.equal((await api(admin).get('/api/customers?search=Essam')).body.total, 1);
    const u = await api(admin).put(`/api/customers/${cust.id}`).send({ nameAr: 'أحمد' });
    assert.equal(u.body.data.nameAr, 'أحمد');
  });
});

describe('error codes', () => {
  it('the English message stays and a stable code is added', async () => {
    const nf = await api(admin).get('/api/customers/64b000000000000000000000');
    assert.equal(nf.status, 404);
    assert.equal(nf.body.code, 'NOT_FOUND');
    assert.match(nf.body.message, /not found/i);
    const bad = await api(admin).get('/api/customers/bad');
    assert.equal(bad.body.code, 'INVALID_ID');
    assert.equal((await api().get('/api/customers')).body.code, 'UNAUTHORIZED');
  });
  it('stock, credit limit and role errors', async () => {
    const stock = await api(sales).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 99 }] });
    assert.equal(stock.status, 400);
    assert.equal(stock.body.code, 'INSUFFICIENT_STOCK', stock.body.message);
    const limit = await api(sales).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 3 }] });
    assert.equal(limit.status, 400);
    assert.equal(limit.body.code, 'CREDIT_LIMIT_EXCEEDED', limit.body.message);
    const price = await api(sales).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 1, unitPrice: 1 }] });
    assert.equal(price.status, 403);
    assert.equal(typeof price.body.code, 'string');
    assert.equal((await api(sales).post('/api/users').send({})).body.code, 'FORBIDDEN');
  });
  it('mapping for the other common messages, and success answers are untouched', () => {
    assert.equal(codeFor(400, 'Insufficient balance in cashbox "X" (Kz). Available: 1, required: 2.'), 'INSUFFICIENT_CASH');
    assert.equal(codeFor(403, 'Account is locked after too many failed sign-in attempts. Please contact your administrator.'), 'ACCOUNT_LOCKED');
    assert.equal(codeFor(403, 'You do not have access to this warehouse.'), 'WAREHOUSE_ACCESS_DENIED');
    assert.equal(codeFor(400, 'Customer "X" is inactive.'), 'INACTIVE');
    assert.equal(codeFor(400, 'Amount must be greater than zero.'), 'AMOUNT_MUST_BE_POSITIVE');
    assert.equal(codeFor(500, 'boom'), 'SERVER_ERROR');
    assert.equal(codeFor(400, 'something new'), 'BAD_REQUEST');
  });
  it('a successful answer has no code', async () => {
    const r = await api(admin).get('/api/customers');
    assert.equal(r.status, 200);
    assert.equal(r.body.code, undefined);
  });
});
