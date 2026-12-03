const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');

let admin;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
});
after(disconnect);

describe('customer and supplier codes', () => {
  it('gives a new customer a code and returns it', async () => {
    const r = await api(admin).post('/api/customers').send({ name: 'Code One', phone: '0900000001', city: 'Minya' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.match(r.body.data.code, /^CUS-\d+$/, `got ${r.body.data.code}`);
    const found = (await api(admin).get(`/api/customers?search=${encodeURIComponent(r.body.data.code)}`)).body.data;
    assert.ok(found.some((c) => c.id === r.body.data.id), 'a customer can be found by its code');
  });

  it('takes a code the user typed, uppercased', async () => {
    const r = await api(admin).post('/api/customers').send({ name: 'Code Two', phone: '0900000002', city: 'Minya', code: 'ab-7' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.code, 'AB-7');
  });

  it('gives a new supplier a code', async () => {
    const r = await api(admin).post('/api/suppliers').send({ name: 'Code Supplier' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.match(r.body.data.code, /^SUP-\d+$/);
  });
});

describe('opening balance on the party form', () => {
  it('posts a customer opening balance per currency and shows it on the balance', async () => {
    const r = await api(admin).post('/api/customers').send({
      name: 'Opening One', phone: '0900000011', city: 'Minya', openingBalance: { usd: 120, kz: 0 },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.balanceUsd, 120);
    assert.equal(r.body.data.balanceKz, 0, 'nothing invented in Kz');
    const obs = (await api(admin).get(`/api/opening-balances?kind=CUSTOMER&partyId=${r.body.data.id}`)).body.data;
    assert.equal(obs.length, 1);
    assert.equal(obs[0].currency, 'USD');
    assert.equal(obs[0].amount, 120);
  });

  it('posts both currencies separately when both are given', async () => {
    const r = await api(admin).post('/api/customers').send({
      name: 'Opening Two', phone: '0900000012', city: 'Minya', openingBalanceUsd: 50, openingBalanceKz: 7000,
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.balanceUsd, 50);
    assert.equal(r.body.data.balanceKz, 7000);
    const obs = (await api(admin).get(`/api/opening-balances?kind=CUSTOMER&partyId=${r.body.data.id}`)).body.data;
    assert.equal(obs.length, 2, 'one document per currency');
  });

  it('records what we owe a new supplier', async () => {
    const r = await api(admin).post('/api/suppliers').send({ name: 'Opening Supplier', openingBalance: { usd: 300, kz: 0 } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.balanceUsd, 300);
    const obs = (await api(admin).get(`/api/opening-balances?kind=SUPPLIER&partyId=${r.body.data.id}`)).body.data;
    assert.equal(obs.length, 1);
    assert.equal(obs[0].direction, 'PAYABLE');
  });

  it('refuses a negative opening balance before the party is made', async () => {
    const r = await api(admin).post('/api/customers').send({ name: 'Opening Bad', phone: '0900000013', city: 'Minya', openingBalance: { usd: -5 } });
    assert.equal(r.status, 400);
    const found = (await api(admin).get('/api/customers?search=Opening%20Bad')).body.data;
    assert.equal(found.length, 0, 'no customer was left behind');
  });
});
