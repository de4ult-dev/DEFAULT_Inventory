const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');

let admin, acc, sales, ext, loc;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  acc = (await makeUser('ACCOUNTANT')).token;
  sales = (await makeUser('SALES')).token;
});
after(disconnect);

describe('suppliers', () => {
  it('requires login', async () => {
    assert.equal((await api().get('/api/suppliers')).status, 401);
  });
  it('create: name is required', async () => {
    assert.equal((await api(admin).post('/api/suppliers').send({ city: 'x' })).status, 400);
  });
  it('create: EXTERNAL defaults to USD, LOCAL defaults to Kz', async () => {
    const e = await api(acc).post('/api/suppliers').send({ name: 'Shenzhen Ltd', type: 'EXTERNAL', city: 'Shenzhen', phone: '+86' });
    assert.equal(e.status, 201);
    assert.equal(e.body.data.defaultCurrency, 'USD');
    assert.equal(e.body.data.balanceUsd, 0);
    ext = e.body.data.id;
    const l = await api(admin).post('/api/suppliers').send({ name: 'Luanda Wholesale' });
    assert.equal(l.body.data.type, 'LOCAL');
    assert.equal(l.body.data.defaultCurrency, 'Kz');
    loc = l.body.data.id;
  });
  it('only SUPER_ADMIN, MANAGER, ACCOUNTANT can write; others can read', async () => {
    assert.equal((await api(sales).get('/api/suppliers')).status, 200);
    assert.equal((await api(sales).post('/api/suppliers').send({ name: 'X' })).status, 403);
    assert.equal((await api(sales).put(`/api/suppliers/${ext}`).send({ city: 'X' })).status, 403);
  });
  it('list: search, type and status filters', async () => {
    assert.equal((await api(admin).get('/api/suppliers')).body.total, 2);
    assert.equal((await api(admin).get('/api/suppliers?type=EXTERNAL')).body.total, 1);
    assert.equal((await api(admin).get('/api/suppliers?search=shenz')).body.data[0].name, 'Shenzhen Ltd');
  });
  it('get one: ok, 404, bad id', async () => {
    assert.equal((await api(admin).get(`/api/suppliers/${ext}`)).body.data.city, 'Shenzhen');
    assert.equal((await api(admin).get('/api/suppliers/64b000000000000000000000')).status, 404);
    assert.equal((await api(admin).get('/api/suppliers/zzz')).status, 400);
  });
  it('update: changes fields but never the balance', async () => {
    const r = await api(admin).put(`/api/suppliers/${ext}`).send({ city: 'Guangzhou', balances: { usd: 5000 }, balanceUsd: 5000 });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.city, 'Guangzhou');
    assert.equal(r.body.data.balanceUsd, 0);
  });
  it('status: deactivate and reactivate, no delete', async () => {
    assert.equal((await api(admin).patch(`/api/suppliers/${loc}/status`).send({})).status, 400);
    const off = await api(admin).patch(`/api/suppliers/${loc}/status`).send({ isActive: false });
    assert.equal(off.body.data.status, 'Inactive');
    const inactive = (await api(admin).get('/api/suppliers?status=inactive')).body;
    assert.equal(inactive.total, 1);
    assert.equal(inactive.data[0].id, loc);
    assert.equal((await api(admin).get('/api/suppliers?status=active')).body.data[0].id, ext);
    assert.equal((await api(admin).delete(`/api/suppliers/${loc}`)).status, 404);
  });
});
