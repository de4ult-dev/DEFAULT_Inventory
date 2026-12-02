const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');
const CashMove = require('../../src/modules/treasury/cashMove');

let admin, mgr, acc, sales, prod;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  acc = (await makeUser('ACCOUNTANT')).token;
  sales = (await makeUser('SALES')).token;
  prod = await seed.product(admin, { openingStock: 50 });
});
after(disconnect);

const post = (t, body) => api(t).post('/api/opening-balances').send(body);

describe('opening balances: customers', () => {
  let c, doc;
  it('who may create, validation', async () => {
    c = await seed.customer(admin, {});
    assert.equal((await api().get('/api/opening-balances')).status, 401);
    assert.equal((await post(sales, { kind: 'CUSTOMER', partyId: c.id, currency: 'USD', amount: 10 })).status, 403);
    assert.equal((await post(acc, { kind: 'NOPE', partyId: c.id, currency: 'USD', amount: 10 })).status, 400);
    assert.equal((await post(acc, { kind: 'CUSTOMER', partyId: 'x', currency: 'USD', amount: 10 })).status, 400);
    assert.equal((await post(acc, { kind: 'CUSTOMER', partyId: c.id, currency: 'EUR', amount: 10 })).status, 400);
    assert.equal((await post(acc, { kind: 'CUSTOMER', partyId: c.id, currency: 'USD', amount: 0 })).status, 400);
    assert.equal((await post(acc, { kind: 'CUSTOMER', partyId: c.id, currency: 'USD', amount: 5, direction: 'PAYABLE' })).status, 400);
    assert.equal((await post(acc, { kind: 'CUSTOMER', partyId: '64b000000000000000000000', currency: 'USD', amount: 5 })).status, 404);
  });
  it('a debt opening raises the balance in its own currency only', async () => {
    const r = await post(acc, { kind: 'CUSTOMER', partyId: c.id, currency: 'USD', amount: 120.5, direction: 'DEBIT', date: '2026-01-01', notes: 'old debt' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    doc = r.body.data;
    assert.match(doc.number, /^OB-/);
    const cc = await seed.getCustomer(admin, c.id);
    assert.equal(cc.balanceUsd, 120.5);
    assert.equal(cc.balanceKz, 0);
    const kz = await post(acc, { kind: 'CUSTOMER', partyId: c.id, currency: 'Kz', amount: 50000 });
    assert.equal(kz.status, 201);
    assert.equal((await seed.getCustomer(admin, c.id)).balanceKz, 50000);
    assert.equal((await seed.getCustomer(admin, c.id)).balanceUsd, 120.5);
  });
  it('one opening per currency; shows in the statement; status says open', async () => {
    assert.equal((await post(acc, { kind: 'CUSTOMER', partyId: c.id, currency: 'USD', amount: 1 })).status, 409);
    const st = (await api(admin).get(`/api/opening-balances/status?kind=CUSTOMER&partyId=${c.id}`)).body.data;
    assert.equal(st.locked, false);
    assert.equal(st.openingBalances.length, 2);
    assert.equal((await api(admin).get(`/api/opening-balances?kind=customer&partyId=${c.id}`)).body.total, 2);
    const stm = await api(admin).get(`/api/customers/${c.id}/statement`);
    assert.equal(stm.status, 200);
    const op = stm.body.data.entries.filter((e) => e.entryType === 'OPENING_BALANCE');
    assert.equal(op.length, 2);
    assert.deepEqual(op.find((e) => e.amounts.usd > 0).amounts, { usd: 120.5, kz: 0 });
  });
  it('locks once the customer has a real movement', async () => {
    const inv = await api(sales).post('/api/invoices').send({ customerId: c.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 1 }] });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    assert.equal((await api(admin).get(`/api/opening-balances/status?kind=CUSTOMER&partyId=${c.id}`)).body.data.locked, true);
    assert.equal((await api(mgr).post(`/api/opening-balances/${doc.id}/cancel`).send({})).status, 409);
    const c2 = await seed.customer(admin, {});
    await api(sales).post('/api/invoices').send({ customerId: c2.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 1 }] });
    assert.equal((await post(acc, { kind: 'CUSTOMER', partyId: c2.id, currency: 'Kz', amount: 5 })).status, 409);
  });
  it('cancelling (while open) takes the balance back; credit direction', async () => {
    const c3 = await seed.customer(admin, {});
    const d = (await post(acc, { kind: 'CUSTOMER', partyId: c3.id, currency: 'USD', amount: 40, direction: 'CREDIT' })).body.data;
    assert.equal((await seed.getCustomer(admin, c3.id)).balanceUsd, 0);
    assert.equal((await seed.getCustomer(admin, c3.id)).creditUsd, 40);
    assert.equal((await api(acc).post(`/api/opening-balances/${d.id}/cancel`).send({})).status, 403);
    const r = await api(mgr).post(`/api/opening-balances/${d.id}/cancel`).send({ reason: 'wrong customer' });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.status, 'CANCELLED');
    assert.equal((await seed.getCustomer(admin, c3.id)).creditUsd, 0);
    assert.equal((await api(mgr).post(`/api/opening-balances/${d.id}/cancel`).send({})).status, 400);
    assert.equal((await post(acc, { kind: 'CUSTOMER', partyId: c3.id, currency: 'USD', amount: 45, direction: 'CREDIT' })).status, 201);
  });
});

describe('opening balances: suppliers', () => {
  it('payable raises what we owe, in one currency; cancel takes it back', async () => {
    const s = await seed.supplier(admin, {});
    const r = await post(acc, { kind: 'SUPPLIER', partyId: s.id, currency: 'USD', amount: 900 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const got = await seed.getSupplier(admin, s.id);
    assert.equal(JSON.stringify(got).includes('900'), true);
    assert.equal((await post(acc, { kind: 'SUPPLIER', partyId: s.id, currency: 'USD', amount: 5, direction: 'DEBIT' })).status, 400);
    assert.equal((await api(mgr).post(`/api/opening-balances/${r.body.data.id}/cancel`).send({})).status, 200);
    assert.equal(JSON.stringify(await seed.getSupplier(admin, s.id)).includes('900'), false);
  });
});

describe('opening balances: cashboxes', () => {
  it('puts money in an empty cashbox as an opening movement; locked after other movements', async () => {
    const box = await Cashbox.create({ name: 'Old safe', currency: 'Kz', balance: 0 });
    assert.equal((await post(acc, { kind: 'CASHBOX', partyId: String(box._id), currency: 'USD', amount: 10 })).status, 400);
    const r = await post(acc, { kind: 'CASHBOX', partyId: String(box._id), currency: 'Kz', amount: 250000 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal((await Cashbox.findById(box._id)).balance, 250000);
    const mv = await CashMove.find({ cashboxId: box._id });
    assert.equal(mv.length, 1);
    assert.equal(mv[0].category, 'OPENING_BALANCE');
    assert.equal((await post(acc, { kind: 'CASHBOX', partyId: String(box._id), currency: 'Kz', amount: 1 })).status, 409);
    assert.equal((await api(mgr).post(`/api/opening-balances/${r.body.data.id}/cancel`).send({})).status, 200);
    assert.equal((await Cashbox.findById(box._id)).balance, 0);
    // after a cancel the starting point is open again
    const again = await post(acc, { kind: 'CASHBOX', partyId: String(box._id), currency: 'Kz', amount: 100 });
    assert.equal(again.status, 201);
    const other = await Cashbox.create({ name: 'Other', currency: 'USD', balance: 5 });
    assert.equal((await post(acc, { kind: 'CASHBOX', partyId: String(other._id), currency: 'USD', amount: 5 })).status, 409);
    // a spend from the cashbox locks it
    await Cashbox.updateOne({ _id: box._id }, { $set: { balance: 100 } });
    await CashMove.create({ cashboxId: box._id, direction: 'OUT', amount: 10, currency: 'Kz', balanceBefore: 100, balanceAfter: 90, category: 'EXPENSE', referenceType: 'EXPENSE' });
    assert.equal((await api(mgr).post(`/api/opening-balances/${again.body.data.id}/cancel`).send({})).status, 409);
  });
});
