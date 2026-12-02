const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');

let admin, mgr, acc, sales, viewer;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  acc = (await makeUser('ACCOUNTANT')).token;
  sales = (await makeUser('SALES')).token;
  viewer = (await makeUser('VIEWER')).token;
});
after(disconnect);

describe('cashbox transfer: list, detail, cancel', () => {
  let a, b, tr;
  it('setup and list', async () => {
    a = (await api(admin).post('/api/cashboxes').send({ name: 'TA', currency: 'USD', openingBalance: 100 })).body.data;
    b = (await api(admin).post('/api/cashboxes').send({ name: 'TB', currency: 'USD' })).body.data;
    const r = await api(acc).post('/api/cashboxes/transfer').send({ fromCashboxId: a.id, toCashboxId: b.id, amount: 40 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    tr = r.body.data;
    const l = await api(viewer).get('/api/cashboxes/transfers');
    assert.equal(l.status, 200);
    const row = l.body.data.find((t) => t.number === tr.number);
    assert.equal(row.status, 'POSTED');
    assert.equal(row.from.cashbox, 'TA');
    assert.equal(row.to.cashbox, 'TB');
    assert.equal((await api(viewer).get(`/api/cashboxes/transfers/${tr.number}`)).body.data.amount, 40);
    assert.equal((await api(viewer).get('/api/cashboxes/transfers/TRF-NOPE')).status, 404);
  });
  it('only SUPER_ADMIN and MANAGER cancel; unknown number is 404', async () => {
    assert.equal((await api(acc).post(`/api/cashboxes/transfers/${tr.number}/cancel`).send({})).status, 403);
    assert.equal((await api(mgr).post('/api/cashboxes/transfers/TRF-NOPE/cancel').send({})).status, 404);
  });
  it('refused when the receiving box no longer has the money', async () => {
    await api(admin).post('/api/cashboxes/transfer').send({ fromCashboxId: b.id, toCashboxId: a.id, amount: 30 });
    const r = await api(mgr).post(`/api/cashboxes/transfers/${tr.number}/cancel`).send({});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal((await Cashbox.findById(b.id)).balance, 10);
  });
  it('cancel puts the money back once, and not twice', async () => {
    const t2 = (await api(admin).post('/api/cashboxes/transfer').send({ fromCashboxId: a.id, toCashboxId: b.id, amount: 5 })).body.data;
    const r = await api(mgr).post(`/api/cashboxes/transfers/${t2.number}/cancel`).send({ reason: 'wrong box' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'CANCELLED');
    assert.equal((await Cashbox.findById(b.id)).balance, 10);
    assert.equal((await api(mgr).post(`/api/cashboxes/transfers/${t2.number}/cancel`).send({})).status, 400);
    assert.equal((await api(admin).get('/api/cashboxes/transfers?status=cancelled')).body.data.length, 1);
  });
});

describe('cashbox movements: opening and closing balance', () => {
  it('a period shows the balance before and after it', async () => {
    const box = (await api(admin).post('/api/cashboxes').send({ name: 'MV', currency: 'Kz', openingBalance: 1000 })).body.data;
    const other = (await api(admin).post('/api/cashboxes').send({ name: 'MV2', currency: 'Kz' })).body.data;
    await api(admin).post('/api/cashboxes/transfer').send({ fromCashboxId: box.id, toCashboxId: other.id, amount: 250 });
    const all = await api(viewer).get(`/api/cashboxes/${box.id}/movements`);
    assert.equal(all.status, 200);
    assert.equal(all.body.summary.openingBalance, 0);
    assert.equal(all.body.summary.closingBalance, 750);
    assert.equal(all.body.summary.out, 250);
    const future = await api(viewer).get(`/api/cashboxes/${box.id}/movements?from=2099-01-01`);
    assert.equal(future.body.summary.openingBalance, 750);
    assert.equal(future.body.summary.closingBalance, 750);
    const past = await api(viewer).get(`/api/cashboxes/${box.id}/movements?to=2000-01-01`);
    assert.equal(past.body.summary.closingBalance, past.body.summary.openingBalance);
  });
});

describe('party balances: last payment and overdue', () => {
  it('a customer who owes and never paid is overdue; totals stay per currency', async () => {
    const c = await seed.customer(admin, {});
    await api(acc).post('/api/opening-balances').send({ kind: 'CUSTOMER', partyId: c.id, currency: 'USD', amount: 50, direction: 'DEBIT' });
    const r = await api(viewer).get('/api/reports/party-balances?onlyOpen=true');
    assert.equal(r.status, 200);
    const row = r.body.customers.find((x) => x.id === c.id);
    assert.equal(row.lastPayment, null);
    assert.equal(row.overdue, true);
    assert.ok(r.body.summary.customersOweUs.usd >= 50);
    assert.equal((await api(viewer).get('/api/reports/party-balances?asOf=bad')).status, 400);
    const only = await api(viewer).get('/api/reports/party-balances?overdue=true');
    assert.ok(only.body.customers.every((x) => x.overdue));
  });
  it('debts aging: open invoices in buckets', async () => {
    const r = await api(viewer).get('/api/reports/debts-aging');
    assert.equal(r.status, 200);
    assert.ok('over90' in r.body.buckets && 'current' in r.body.buckets);
    assert.equal((await api(sales).get('/api/reports/debts-aging')).status, 403);
    assert.equal((await api(viewer).get('/api/reports/debts-aging?customerId=x')).status, 400);
  });
});

describe('supplier statement', () => {
  it('orders, local purchases, payments and openings with a running balance per currency', async () => {
    const loc = await seed.supplier(admin, { type: 'LOCAL' });
    const pk = await seed.product(admin, { currency: 'Kz', cost: 0, openingStock: 0 });
    await api(acc).post('/api/purchases/local').send({ supplierId: loc.id, items: [{ productId: pk.id, quantity: 10, unitCost: 100 }] });
    const cb = await Cashbox.create({ name: 'SS Kz', currency: 'Kz', balance: 5000 });
    const p = await api(acc).post('/api/supplier-payments').send({ supplierId: loc.id, cashboxId: String(cb._id), amount: 400 });
    assert.equal(p.status, 201, JSON.stringify(p.body));
    const r = await api(viewer).get(`/api/suppliers/${loc.id}/statement`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.summary.closingBalance.kz, 600);
    assert.equal(r.body.summary.closingBalance.usd, 0);
    assert.equal(r.body.summary.charged.kz, 1000);
    assert.equal(r.body.summary.paid.kz, 400);
    assert.equal(r.body.reconciliation.difference.kz, 0);
    assert.equal(r.body.data.length, 2);
    assert.equal(r.body.data[1].runningBalance.kz, 600);
    const onlyPay = await api(viewer).get(`/api/suppliers/${loc.id}/statement?type=payment`);
    assert.equal(onlyPay.body.data.length, 1);
    const later = await api(viewer).get(`/api/suppliers/${loc.id}/statement?from=2099-01-01`);
    assert.equal(later.body.summary.openingBalance.kz, 600);
    assert.equal(later.body.data.length, 0);
    assert.equal((await api(viewer).get(`/api/suppliers/${loc.id}/statement?type=zzz`)).status, 400);
    assert.equal((await api(viewer).get('/api/suppliers/x/statement')).status, 400);
    assert.equal((await api(viewer).get('/api/suppliers/64b000000000000000000000/statement')).status, 404);
    assert.equal((await api().get(`/api/suppliers/${loc.id}/statement`)).status, 401);
  });
});
