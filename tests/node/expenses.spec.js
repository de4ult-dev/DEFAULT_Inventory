const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const Cashbox = require('../../src/modules/treasury/cashbox');

let admin, mgr, acc, sales, viewer, boxKz, boxUsd, e1, e2;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  acc = (await makeUser('ACCOUNTANT')).token;
  sales = (await makeUser('SALES')).token;
  viewer = (await makeUser('VIEWER')).token;
  boxKz = await Cashbox.create({ name: 'Kz box', currency: 'Kz', balance: 10000 });
  boxUsd = await Cashbox.create({ name: 'USD box', currency: 'USD', balance: 50 });
});
after(disconnect);

const post = (t, url, body = {}) => api(t).post(url).send(body);
const box = async (b) => (await Cashbox.findById(b._id)).balance;
const exp = (over = {}) => ({ category: 'RENT', amount: 2500, currency: 'Kz', cashboxId: String(boxKz._id), description: 'December rent', ...over });

describe('expenses: create', () => {
  it('login and roles', async () => {
    assert.equal((await api().get('/api/expenses')).status, 401);
    assert.equal((await post(sales, '/api/expenses', exp())).status, 403);
    assert.equal((await api(sales).get('/api/expenses')).status, 403);
    assert.equal((await api(viewer).get('/api/expenses')).status, 200);
    assert.equal((await post(viewer, '/api/expenses', exp())).status, 403);
  });
  it('categories list', async () => {
    const r = await api(acc).get('/api/expenses/categories');
    assert.equal(r.status, 200);
    assert.ok(r.body.data.includes('RENT') && r.body.data.includes('OTHER'));
  });
  it('validates', async () => {
    assert.equal((await post(admin, '/api/expenses', exp({ cashboxId: 'x' }))).status, 400);
    assert.equal((await post(admin, '/api/expenses', exp({ amount: 0 }))).status, 400);
    assert.equal((await post(admin, '/api/expenses', exp({ category: 'PIZZA' }))).status, 400);
    assert.equal((await post(admin, '/api/expenses', exp({ currency: 'EUR' }))).status, 400);
    assert.equal((await post(admin, '/api/expenses', exp({ cashboxId: '64b000000000000000000000' }))).status, 404);
  });
  it('a Kz expense from a Kz cashbox, same currency, no rate', async () => {
    const r = await post(admin, '/api/expenses', exp());
    assert.equal(r.status, 201, JSON.stringify(r.body));
    e1 = r.body.data;
    assert.match(e1.number, /^EXP-/);
    assert.equal(e1.status, 'Posted');
    assert.equal(e1.isLumpSum, true);
    assert.deepEqual(e1.paid, { amount: 2500, currency: 'Kz' });
    assert.equal(e1.exchangeRate, null);
    assert.equal(e1.cashbox, 'Kz box');
    assert.equal(e1.cashboxBalance, 7500);
    assert.equal(await box(boxKz), 7500);
  });
  it('a USD expense from a Kz cashbox needs a rate, and shows what really left', async () => {
    assert.equal((await post(admin, '/api/expenses', exp({ category: 'OFFICE', amount: 1, currency: 'USD' }))).status, 400);
    assert.equal(await box(boxKz), 7500);
    const r = await post(admin, '/api/expenses', exp({ category: 'OFFICE', amount: 1, currency: 'USD', exchangeRate: 900, isLumpSum: false, description: 'Office paper' }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    e2 = r.body.data;
    assert.equal(e2.amount, 1);
    assert.equal(e2.currency, 'USD');
    assert.deepEqual(e2.paid, { amount: 900, currency: 'Kz' });
    assert.equal(e2.exchangeRate, 900);
    assert.equal(e2.isLumpSum, false);
    assert.equal(await box(boxKz), 6600);
  });
  // A manager over the balance is refused. An accountant over the balance waits for approval: see expenses-approval.spec.js.
  it('no money (manager), inactive cashbox: refused, nothing moves', async () => {
    assert.equal((await post(mgr, '/api/expenses', exp({ amount: 999999 }))).status, 400);
    assert.equal((await post(mgr, '/api/expenses', exp({ cashboxId: String(boxUsd._id), currency: 'USD', amount: 80 }))).status, 400);
    await Cashbox.updateOne({ _id: boxUsd._id }, { isActive: false });
    assert.equal((await post(admin, '/api/expenses', exp({ cashboxId: String(boxUsd._id), currency: 'USD', amount: 5 }))).status, 400);
    await Cashbox.updateOne({ _id: boxUsd._id }, { isActive: true });
    assert.equal(await box(boxKz), 6600);
    assert.equal(await box(boxUsd), 50);
  });
  it('an approval or overdraft flag in the body does nothing', async () => {
    const r = await post(mgr, '/api/expenses', exp({ amount: 999999, allowOverdraft: true, isApproved: true }));
    assert.equal(r.status, 400);
  });
});

describe('expenses: read and cancel', () => {
  it('list, filters, per-currency totals, detail', async () => {
    const all = await api(viewer).get('/api/expenses');
    assert.equal(all.body.total, 2);
    assert.deepEqual(all.body.totals, { usd: 1, kz: 2500 });
    assert.equal((await api(viewer).get('/api/expenses?category=office')).body.total, 1);
    assert.equal((await api(viewer).get('/api/expenses?currency=USD')).body.total, 1);
    assert.equal((await api(viewer).get(`/api/expenses?cashboxId=${boxKz._id}`)).body.total, 2);
    assert.equal((await api(viewer).get('/api/expenses?search=december')).body.total, 1);
    const d = await api(viewer).get(`/api/expenses/${e1.id}`);
    assert.equal(d.body.data.createdByName, 'Test SUPER_ADMIN');
    assert.equal((await api(viewer).get('/api/expenses/64b000000000000000000000')).status, 404);
    assert.equal((await api(viewer).get('/api/expenses/bad')).status, 400);
  });
  it('only SUPER_ADMIN and MANAGER cancel; the money goes back', async () => {
    assert.equal((await post(acc, `/api/expenses/${e2.id}/cancel`)).status, 403);
    const r = await post(mgr, `/api/expenses/${e2.id}/cancel`, { reason: 'wrong box' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'Cancelled');
    assert.equal(r.body.data.cancelReason, 'wrong box');
    assert.equal(await box(boxKz), 7500);
    assert.equal((await post(mgr, `/api/expenses/${e2.id}/cancel`)).status, 400);
    assert.equal((await post(admin, '/api/expenses/64b000000000000000000000/cancel')).status, 404);
    assert.equal((await post(admin, '/api/expenses/bad/cancel')).status, 400);
  });
  it('cancelled expenses leave the totals', async () => {
    const all = await api(viewer).get('/api/expenses');
    assert.equal(all.body.total, 2);
    assert.deepEqual(all.body.totals, { usd: 0, kz: 2500 });
    assert.equal((await api(viewer).get('/api/expenses?status=cancelled')).body.total, 1);
  });
});
