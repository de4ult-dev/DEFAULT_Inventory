const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');

let admin, mgr, acc, sales, viewer, usd, usd2, kz, move;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  acc = (await makeUser('ACCOUNTANT')).token;
  sales = (await makeUser('SALES')).token;
  viewer = (await makeUser('VIEWER')).token;
});
after(disconnect);

const post = (t, url, body = {}) => api(t).post(url).send(body);
const balance = async (id) => (await api(admin).get(`/api/cashboxes/${id}`)).body.data.balance;

describe('cashboxes: create and read', () => {
  it('requires login; only SUPER_ADMIN and MANAGER create', async () => {
    assert.equal((await api().get('/api/cashboxes')).status, 401);
    assert.equal((await post(acc, '/api/cashboxes', { name: 'X', currency: 'USD' })).status, 403);
    assert.equal((await post(sales, '/api/cashboxes', { name: 'X', currency: 'USD' })).status, 403);
  });
  it('validates the body', async () => {
    assert.equal((await post(admin, '/api/cashboxes', { currency: 'USD' })).status, 400);
    assert.equal((await post(admin, '/api/cashboxes', { name: 'X', currency: 'EUR' })).status, 400);
    assert.equal((await post(admin, '/api/cashboxes', { name: 'X', currency: 'USD', openingBalance: -5 })).status, 400);
  });
  it('USD box with an opening balance writes an opening movement', async () => {
    const r = await post(mgr, '/api/cashboxes', { name: 'Main USD', currency: 'USD', openingBalance: 100 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    usd = r.body.data;
    assert.equal(usd.balance, 100);
    assert.equal(usd.currency, 'USD');
    assert.equal(usd.status, 'Active');
    const m = await api(admin).get(`/api/cashboxes/${usd.id}/movements`);
    assert.equal(m.body.total, 1);
    assert.equal(m.body.data[0].category, 'OPENING_BALANCE');
    assert.equal(m.body.data[0].direction, 'IN');
    assert.equal(m.body.data[0].balanceAfter, 100);
    assert.equal(m.body.data[0].performedByName, 'Test MANAGER');
    move = m.body.data[0];
  });
  it('Kz box, second USD box, duplicate name refused', async () => {
    kz = (await post(admin, '/api/cashboxes', { name: 'Main Kz', currency: 'Kz', openingBalance: 50000 })).body.data;
    usd2 = (await post(admin, '/api/cashboxes', { name: 'Safe USD', currency: 'usd' })).body.data;
    assert.equal(kz.balance, 50000);
    assert.equal(usd2.currency, 'USD');
    assert.equal(usd2.balance, 0);
    assert.equal((await post(admin, '/api/cashboxes', { name: 'main usd', currency: 'USD' })).status, 400);
  });
  it('list keeps the two currencies apart', async () => {
    const r = await api(sales).get('/api/cashboxes');
    assert.equal(r.status, 200);
    assert.equal(r.body.total, 3);
    assert.deepEqual(r.body.totals, { usd: 100, kz: 50000 });
    assert.equal((await api(admin).get('/api/cashboxes?currency=Kz')).body.total, 1);
    assert.equal((await api(admin).get('/api/cashboxes?search=safe')).body.total, 1);
    assert.equal((await api(admin).get(`/api/cashboxes/${kz.id}`)).body.data.name, 'Main Kz');
    assert.equal((await api(admin).get('/api/cashboxes/64b000000000000000000000')).status, 404);
    assert.equal((await api(admin).get('/api/cashboxes/bad')).status, 400);
  });
  it('rename works, currency and balance cannot be edited', async () => {
    const r = await api(mgr).put(`/api/cashboxes/${usd2.id}`).send({ name: 'Safe box USD' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.name, 'Safe box USD');
    assert.equal((await api(mgr).put(`/api/cashboxes/${usd2.id}`).send({ name: 'x', balance: 999 })).status, 400);
    assert.equal((await api(mgr).put(`/api/cashboxes/${usd2.id}`).send({ name: 'x', currency: 'Kz' })).status, 400);
    assert.equal((await api(acc).put(`/api/cashboxes/${usd2.id}`).send({ name: 'x' })).status, 403);
  });
});

describe('cashboxes: movements', () => {
  it('ledger roles, summary, filters and detail', async () => {
    assert.equal((await api(sales).get(`/api/cashboxes/${usd.id}/movements`)).status, 403);
    const r = await api(viewer).get(`/api/cashboxes/${usd.id}/movements?direction=in`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.summary, { in: 100, out: 0, openingBalance: 0, closingBalance: 100, currency: 'USD' });
    assert.equal((await api(viewer).get(`/api/cashboxes/${usd.id}/movements?direction=out`)).body.total, 0);
    const d = await api(viewer).get(`/api/cashboxes/movements/${move.id}`);
    assert.equal(d.status, 200, JSON.stringify(d.body));
    assert.equal(d.body.data.cashbox, 'Main USD');
    assert.equal(d.body.data.amount, 100);
    assert.equal((await api(viewer).get('/api/cashboxes/movements/64b000000000000000000000')).status, 404);
    assert.equal((await api(viewer).get('/api/cashboxes/movements/bad')).status, 400);
  });
});

describe('cashboxes: transfers and status', () => {
  let tr;
  it('transfer between two USD boxes', async () => {
    const r = await post(acc, '/api/cashboxes/transfer', { fromCashboxId: usd.id, toCashboxId: usd2.id, amount: 30, description: 'to safe' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    tr = r.body.data;
    assert.match(tr.number, /^TRF-/);
    assert.equal(tr.currency, 'USD');
    assert.equal(await balance(usd.id), 70);
    assert.equal(await balance(usd2.id), 30);
  });
  it('both movements show up and link to each other', async () => {
    const out = await api(admin).get(`/api/cashboxes/movements/${tr.from.movementId}`);
    assert.equal(out.body.data.direction, 'OUT');
    assert.equal(out.body.data.counterpart.cashboxId, usd2.id);
    const inn = await api(admin).get(`/api/cashboxes/${usd2.id}/movements`);
    assert.equal(inn.body.data[0].direction, 'IN');
    assert.equal(inn.body.data[0].reference, tr.number);
  });
  it('refused: no money, other currency, same box, a rate, bad ids, wrong role', async () => {
    assert.equal((await post(admin, '/api/cashboxes/transfer', { fromCashboxId: usd2.id, toCashboxId: usd.id, amount: 500 })).status, 400);
    assert.equal((await post(admin, '/api/cashboxes/transfer', { fromCashboxId: usd.id, toCashboxId: kz.id, amount: 5 })).status, 400);
    assert.equal((await post(admin, '/api/cashboxes/transfer', { fromCashboxId: usd.id, toCashboxId: usd.id, amount: 5 })).status, 400);
    assert.equal((await post(admin, '/api/cashboxes/transfer', { fromCashboxId: usd.id, toCashboxId: usd2.id, amount: 5, exchangeRate: 900 })).status, 400);
    assert.equal((await post(admin, '/api/cashboxes/transfer', { fromCashboxId: 'x', toCashboxId: usd2.id, amount: 5 })).status, 400);
    assert.equal((await post(admin, '/api/cashboxes/transfer', { fromCashboxId: usd.id, toCashboxId: usd2.id, amount: 0 })).status, 400);
    assert.equal((await post(sales, '/api/cashboxes/transfer', { fromCashboxId: usd.id, toCashboxId: usd2.id, amount: 5 })).status, 403);
    assert.equal(await balance(usd.id), 70);
    assert.equal(await balance(kz.id), 50000);
  });
  it('a box with money cannot be deactivated; an empty one can, and then refuses movements', async () => {
    assert.equal((await api(mgr).patch(`/api/cashboxes/${usd2.id}/status`).send({ isActive: false })).status, 400);
    assert.equal((await post(admin, '/api/cashboxes/transfer', { fromCashboxId: usd2.id, toCashboxId: usd.id, amount: 30 })).status, 201);
    const off = await api(mgr).patch(`/api/cashboxes/${usd2.id}/status`).send({ isActive: false });
    assert.equal(off.status, 200, JSON.stringify(off.body));
    assert.equal(off.body.data.status, 'Inactive');
    assert.equal((await post(admin, '/api/cashboxes/transfer', { fromCashboxId: usd.id, toCashboxId: usd2.id, amount: 5 })).status, 400);
    assert.equal((await api(admin).get('/api/cashboxes?status=inactive')).body.total, 1);
    assert.equal((await api(mgr).patch(`/api/cashboxes/${usd2.id}/status`).send({ isActive: true })).body.data.status, 'Active');
    assert.equal((await api(mgr).patch(`/api/cashboxes/${usd2.id}/status`).send({})).status, 400);
    assert.equal((await api(acc).patch(`/api/cashboxes/${usd2.id}/status`).send({ isActive: false })).status, 403);
  });
});
