const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');

// Customer opening debt must be collectible per currency, shown in the statement, and never converted.
let admin, mgr, acc, cust, boxUsd, boxKz;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  acc = (await makeUser('ACCOUNTANT')).token;
  cust = await seed.customer(admin, { type: 'CREDIT' });
  boxUsd = await Cashbox.create({ name: 'OC USD box', currency: 'USD', balance: 0 });
  boxKz = await Cashbox.create({ name: 'OC Kz box', currency: 'Kz', balance: 0 });
});
after(disconnect);

const bal = async () => seed.getCustomer(admin, cust.id);
const box = async (b) => (await Cashbox.findById(b._id)).balance;
const col = (body) => api(acc).post('/api/collections').send({ customerId: cust.id, ...body });
const open = (currency, amount) => api(acc).post('/api/opening-balances').send({ kind: 'CUSTOMER', partyId: cust.id, currency, amount, direction: 'DEBIT', date: '2026-01-01' });

describe('customer opening debt in collections', () => {
  let c1, c2;
  it('opening debts in both currencies sit in their own balances', async () => {
    assert.equal((await open('USD', 100)).status, 201);
    assert.equal((await open('Kz', 50000)).status, 201);
    const b = await bal();
    assert.equal(b.balanceUsd, 100);
    assert.equal(b.balanceKz, 50000);
  });
  it('a USD collection reduces only the USD opening debt', async () => {
    const r = await col({ cashboxId: String(boxUsd._id), amount: 40 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    c1 = r.body.data;
    const b = await bal();
    assert.equal(b.balanceUsd, 60);
    assert.equal(b.balanceKz, 50000);
    assert.equal(await box(boxUsd), 40);
  });
  it('a Kz collection reduces only the Kz opening debt', async () => {
    const r = await col({ cashboxId: String(boxKz._id), amount: 20000 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    c2 = r.body.data;
    const b = await bal();
    assert.equal(b.balanceKz, 30000);
    assert.equal(b.balanceUsd, 60);
  });
  it('a rate with no conversion to do is refused', async () => {
    assert.equal((await col({ cashboxId: String(boxUsd._id), amount: 10, exchangeRate: 900 })).status, 400);
    const b = await bal();
    assert.equal(b.balanceUsd, 60);
    assert.equal(b.balanceKz, 30000);
  });
  it('the statement shows the openings and the collections', async () => {
    const st = await api(admin).get(`/api/customers/${cust.id}/statement`);
    assert.equal(st.status, 200, JSON.stringify(st.body));
    const types = st.body.data.entries.map((e) => e.entryType);
    assert.equal(types.filter((t) => t === 'OPENING_BALANCE').length, 2);
    assert.ok(types.includes('COLLECTION'), JSON.stringify(types));
  });
  it('paying more than the opening debt keeps the excess as credit in the same currency', async () => {
    const r = await col({ cashboxId: String(boxUsd._id), amount: 70 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const b = await bal();
    assert.equal(b.balanceUsd, 0);
    assert.equal(b.creditUsd, 10);
    assert.equal(b.balanceKz, 30000);
    assert.equal(b.creditKz, 0);
  });
  it('the opening debt is locked once a collection exists', async () => {
    const st = (await api(admin).get(`/api/opening-balances/status?kind=CUSTOMER&partyId=${cust.id}`)).body.data;
    assert.equal(st.locked, true);
    const first = (await api(admin).get(`/api/opening-balances?kind=CUSTOMER&partyId=${cust.id}`)).body.data[0];
    assert.equal((await api(mgr).post(`/api/opening-balances/${first.id}/cancel`).send({})).status, 409);
  });
  it('cancelling the collections puts the opening debt back', async () => {
    assert.equal((await api(mgr).post(`/api/collections/${c2.id}/cancel`).send({ reason: 'typo' })).status, 200);
    assert.equal((await bal()).balanceKz, 50000);
    assert.equal(await box(boxKz), 0);
    assert.equal((await api(mgr).post(`/api/collections/${c1.id}/cancel`).send({ reason: 'typo' })).status, 200);
    const b = await bal();
    assert.equal(b.balanceUsd, 30); // 100 opening minus the 70 collection that is still posted
    assert.equal(b.balanceKz, 50000);
  });
});

describe('a collection paid in one currency and settled in the other', () => {
  let xc, kzBox, usdBox;
  before(async () => {
    xc = await seed.customer(admin, { type: 'CREDIT' });
    kzBox = await Cashbox.create({ name: 'XC Kz box', currency: 'Kz', balance: 0 });
    usdBox = await Cashbox.create({ name: 'XC USD box', currency: 'USD', balance: 0 });
    const r = await api(acc).post('/api/opening-balances').send({
      kind: 'CUSTOMER', partyId: xc.id, currency: 'USD', amount: 60, direction: 'DEBIT', date: '2026-01-01' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  });
  it('Kz paid into the Kz cashbox settles USD debt at the rate the user enters, and both amounts are stored', async () => {
    const r = await api(acc).post('/api/collections').send({
      customerId: xc.id, cashboxId: String(kzBox._id), amount: 13000, debtCurrency: 'USD', exchangeRate: 1300 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const c = r.body.data;
    assert.equal(c.amount, 13000);
    assert.equal(c.currency, 'Kz');
    assert.equal(c.debtCurrency, 'USD');
    assert.equal(c.rate, 1300);
    assert.equal(c.appliedAmount, 10, 'Kz 13,000 at 1,300 per USD settles USD 10');
    assert.equal(c.appliedCurrency, 'USD');
    assert.equal(c.cashboxCurrency, 'Kz');
    // The money sits in the Kz cashbox in Kz; the USD cashbox never sees it.
    assert.equal(await box(kzBox), 13000);
    assert.equal(await box(usdBox), 0);
    // The USD debt falls by the applied amount; there is no Kz debt to touch.
    const b = await seed.getCustomer(admin, xc.id);
    assert.equal(b.balanceUsd, 50);
    assert.equal(b.balanceKz, 0);
    // The receipt and the list carry the rate and both amounts.
    const got = (await api(admin).get(`/api/collections/${c.id}`)).body.data;
    assert.equal(got.rate, 1300);
    assert.equal(got.appliedAmount, 10);
    assert.equal(got.appliedCurrency, 'USD');
    const list = (await api(admin).get('/api/collections')).body.data.find((x) => x.id === c.id);
    assert.equal(list.rate, 1300);
    assert.equal(list.appliedAmount, 10);
    // Cancelling puts the USD debt back and takes the Kz out of the Kz cashbox.
    assert.equal((await api(mgr).post(`/api/collections/${c.id}/cancel`).send({ reason: 'typo' })).status, 200);
    assert.equal((await seed.getCustomer(admin, xc.id)).balanceUsd, 60);
    assert.equal(await box(kzBox), 0);
  });
});
