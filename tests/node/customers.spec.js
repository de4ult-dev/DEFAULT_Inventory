const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');

let admin, sales, viewer, id;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  sales = (await makeUser('SALES')).token;
  viewer = (await makeUser('VIEWER')).token;
});
after(disconnect);

const valid = { name: 'Nour Trading', phone: '0100', city: 'Luanda', company: 'Nour Co', email: 'n@x.com', tin: 'T-1', creditLimitUsd: '500', creditLimitKz: '100,000' };

describe('customers', () => {
  it('requires login', async () => {
    assert.equal((await api().get('/api/customers')).status, 401);
  });
  it('create: needs name, phone, city', async () => {
    assert.equal((await api(admin).post('/api/customers').send({ phone: '1', city: 'a' })).status, 400);
    assert.equal((await api(admin).post('/api/customers').send({ name: 'a', city: 'a' })).status, 400);
    assert.equal((await api(admin).post('/api/customers').send({ name: 'a', phone: '1' })).status, 400);
  });
  it('create: rejects a bad credit limit', async () => {
    const r = await api(admin).post('/api/customers').send({ ...valid, creditLimitUsd: '-5' });
    assert.equal(r.status, 400);
  });
  it('create: works and returns the page shape (balances start at 0, Active)', async () => {
    const r = await api(sales).post('/api/customers').send(valid);
    assert.equal(r.status, 201);
    const d = r.body.data;
    id = d.id;
    assert.equal(d.name, 'Nour Trading');
    assert.equal(d.tin, 'T-1');
    assert.equal(d.balanceUsd, 0);
    assert.equal(d.balanceKz, 0);
    assert.equal(d.creditLimitUsd, 500);
    assert.equal(d.creditLimitKz, 100000);
    assert.equal(d.status, 'Active');
  });
  it('viewer can read but not write', async () => {
    assert.equal((await api(viewer).get('/api/customers')).status, 200);
    assert.equal((await api(viewer).post('/api/customers').send(valid)).status, 403);
    assert.equal((await api(viewer).put(`/api/customers/${id}`).send({ city: 'X' })).status, 403);
    assert.equal((await api(viewer).patch(`/api/customers/${id}/status`).send({ isActive: false })).status, 403);
  });
  it('list: search and status filter', async () => {
    await api(admin).post('/api/customers').send({ name: 'Zed Shop', phone: '2', city: 'Benguela' });
    const all = await api(admin).get('/api/customers');
    assert.equal(all.body.total, 2);
    const s = await api(admin).get('/api/customers?search=nour');
    assert.equal(s.body.total, 1);
    const byCity = await api(admin).get('/api/customers?search=bengu');
    assert.equal(byCity.body.data[0].name, 'Zed Shop');
    // special characters in search must not crash
    assert.equal((await api(admin).get('/api/customers?search=(')).status, 200);
  });
  it('get one: ok, 404, bad id', async () => {
    assert.equal((await api(admin).get(`/api/customers/${id}`)).body.data.name, 'Nour Trading');
    assert.equal((await api(admin).get('/api/customers/64b000000000000000000000')).status, 404);
    assert.equal((await api(admin).get('/api/customers/abc')).status, 400);
  });
  it('update: changes fields, cannot change the balance', async () => {
    const r = await api(admin).put(`/api/customers/${id}`).send({ city: 'Huambo', balanceUsd: 999, balances: { usd: 999 }, creditLimitUsd: '750' });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.city, 'Huambo');
    assert.equal(r.body.data.creditLimitUsd, 750);
    assert.equal(r.body.data.balanceUsd, 0);
    assert.equal((await api(admin).put(`/api/customers/${id}`).send({ creditLimitUsd: 'abc' })).status, 400);
  });
  it('status: deactivate and activate, never deleted', async () => {
    assert.equal((await api(admin).patch(`/api/customers/${id}/status`).send({}).then((r) => r.status)), 400);
    const off = await api(admin).patch(`/api/customers/${id}/status`).send({ isActive: false });
    assert.equal(off.body.data.status, 'Inactive');
    const ina = (await api(admin).get('/api/customers?status=inactive')).body;
    assert.equal(ina.total, 1);
    assert.equal(ina.data[0].id, id);
    const act = (await api(admin).get('/api/customers?status=active')).body;
    assert.equal(act.total, 1);
    assert.notEqual(act.data[0].id, id);
    const on = await api(admin).patch(`/api/customers/${id}/status`).send({ isActive: true });
    assert.equal(on.body.data.status, 'Active');
    assert.equal((await api(admin).delete(`/api/customers/${id}`)).status, 404);
  });
  it('statement: works for a customer with no activity', async () => {
    const r = await api(admin).get(`/api/customers/${id}/statement`);
    assert.equal(r.status, 200);
    assert.equal(r.body.success, true);
  });
});
