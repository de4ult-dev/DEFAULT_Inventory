const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');
const CashMove = require('../../src/modules/treasury/cashMove');

let admin, mgr, acc, sales, wh, viewer;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  acc = (await makeUser('ACCOUNTANT')).token;
  sales = (await makeUser('SALES')).token;
  wh = (await makeUser('WAREHOUSE')).token;
  viewer = (await makeUser('VIEWER')).token;
});
after(disconnect);

describe('supplier overpayment becomes an advance in the same currency', () => {
  let sup, pk, kzBox, adv;
  before(async () => {
    sup = await seed.supplier(admin, { type: 'LOCAL' });
    pk = await seed.product(admin, { currency: 'Kz', cost: 0, openingStock: 0 });
    await api(acc).post('/api/purchases/local').send({ supplierId: sup.id, items: [{ productId: pk.id, quantity: 10, unitCost: 100 }] });
    kzBox = await Cashbox.create({ name: 'OP Kz', currency: 'Kz', balance: 5000 });
  });
  const pay = (t, b) => api(t).post('/api/supplier-payments').send({ supplierId: sup.id, cashboxId: String(kzBox._id), ...b });
  it('refused without confirmOverpay, and the message says how', async () => {
    const r = await pay(acc, { amount: 1500 });
    assert.equal(r.status, 400);
    assert.match(r.body.message, /confirmOverpay/);
    assert.equal((await Cashbox.findById(kzBox._id)).balance, 5000);
  });
  it('with confirmOverpay: owed goes to 0, the extra is an advance, cash moves in full', async () => {
    const r = await pay(acc, { amount: 1500, confirmOverpay: true });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    adv = r.body.data;
    assert.equal(adv.creditAmount, 500);
    assert.deepEqual(r.body.data.supplierBalances, { usd: 0, kz: 0 });
    assert.deepEqual(r.body.data.supplierCredit, { usd: 0, kz: 500 });
    assert.equal((await Cashbox.findById(kzBox._id)).balance, 3500);
    const s = (await api(viewer).get(`/api/suppliers/${sup.id}`)).body.data;
    assert.equal(s.creditKz, 500);
    assert.equal(s.balanceKz, 0);
  });
  it('statement shows the net position and still reconciles', async () => {
    const r = await api(viewer).get(`/api/suppliers/${sup.id}/statement`);
    assert.equal(r.body.summary.closingBalance.kz, -500);
    assert.equal(r.body.summary.advance.kz, 500);
    assert.equal(r.body.reconciliation.difference.kz, 0);
  });
  it('a new purchase can be paid down with the advance (no cash moves)', async () => {
    await api(acc).post('/api/purchases/local').send({ supplierId: sup.id, items: [{ productId: pk.id, quantity: 4, unitCost: 100 }] });
    assert.equal((await api(sales).post('/api/supplier-payments/apply-credit').send({ supplierId: sup.id, currency: 'Kz' })).status, 403);
    assert.equal((await api(acc).post('/api/supplier-payments/apply-credit').send({ supplierId: sup.id, currency: 'USD' })).status, 400);
    assert.equal((await api(acc).post('/api/supplier-payments/apply-credit').send({ supplierId: sup.id, currency: 'Kz', amount: 900 })).status, 400);
    const r = await api(acc).post('/api/supplier-payments/apply-credit').send({ supplierId: sup.id, currency: 'Kz' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.applied, 400);
    assert.deepEqual(r.body.data.supplierBalances, { usd: 0, kz: 0 });
    assert.deepEqual(r.body.data.supplierCredit, { usd: 0, kz: 100 });
    assert.equal((await Cashbox.findById(kzBox._id)).balance, 3500);
  });
  it('cancelling the overpaid payment is refused once part of the advance was used', async () => {
    const r = await api(mgr).post(`/api/supplier-payments/${adv.id}/cancel`).send({});
    assert.equal(r.status, 409, JSON.stringify(r.body));
  });
  it('an unused advance is taken back on cancel', async () => {
    const s2 = await seed.supplier(admin, { type: 'LOCAL' });
    const r = await api(acc).post('/api/supplier-payments').send({ supplierId: s2.id, cashboxId: String(kzBox._id), amount: 200, confirmOverpay: true });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.creditAmount, 200);
    const c = await api(mgr).post(`/api/supplier-payments/${r.body.data.id}/cancel`).send({});
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.deepEqual(c.body.data.supplierBalances, { usd: 0, kz: 0 });
    const s = (await api(viewer).get(`/api/suppliers/${s2.id}`)).body.data;
    assert.equal(s.creditKz, 0);
  });
});

describe('collection overpayment', () => {
  it('the extra stays as credit in the same currency and the response says so', async () => {
    const c = await seed.customer(admin, { type: 'CREDIT' });
    const box = await Cashbox.create({ name: 'OP USD', currency: 'USD', balance: 0 });
    const r = await api(acc).post('/api/collections').send({ customerId: c.id, cashboxId: String(box._id), amount: 25 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.overpayment.amount, 25);
    assert.equal(r.body.data.overpayment.currency, 'USD');
    assert.equal(r.body.data.overpayment.hadDebt, false);
    assert.deepEqual(r.body.data.warnings, ['NO_DEBT_IN_CURRENCY_KEPT_AS_CREDIT']);
    assert.deepEqual(r.body.data.customerCredit, { usd: 25, kz: 0 });
    assert.equal((await seed.getCustomer(admin, c.id)).creditKz, 0);
  });
});

describe('exchange drafts and settlement', () => {
  let cust, outP, inP, cashKz, draft;
  before(async () => {
    cust = await seed.customer(admin);
    outP = await seed.product(admin, { openingStock: 10 });
    inP = await seed.product(admin, { openingStock: 4 });
    cashKz = await Cashbox.create({ name: 'EX Kz', currency: 'Kz', balance: 1000 });
  });
  const b = (o = {}) => ({ customerId: cust.id, fromProductId: inP.id, toProductId: outP.id, quantity: 2, reason: 'size', ...o });
  const stock = async (p) => (await seed.getProduct(admin, p.id)).stock;

  it('a draft has no effect and no number; roles; validation', async () => {
    assert.equal((await api(viewer).post('/api/exchanges/drafts').send(b())).status, 403);
    assert.equal((await api(sales).post('/api/exchanges/drafts').send(b({ quantity: 0 }))).status, 400);
    assert.equal((await api(sales).post('/api/exchanges/drafts').send(b({ fromProductId: 'x' }))).status, 400);
    assert.equal((await api(sales).post('/api/exchanges/drafts').send(b({ settlement: { mode: 'CASH', direction: 'WE_PAY', amount: 5, currency: 'Kz' } }))).status, 400);
    assert.equal((await api(sales).post('/api/exchanges/drafts').send(b({ settlement: { mode: 'CUSTOMER_BALANCE', direction: 'WE_PAY', amount: 5, currency: 'Kz', exchangeRate: 900 } }))).status, 400);
    const r = await api(sales).post('/api/exchanges/drafts').send(b({ settlement: { mode: 'CASH', direction: 'CUSTOMER_PAYS', amount: 300, currency: 'Kz', cashboxId: String(cashKz._id) } }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    draft = r.body.data;
    assert.equal(draft.status, 'DRAFT');
    assert.equal(draft.settlement.amount, 300);
    assert.equal(await stock(outP), 10);
    assert.equal((await api(admin).get('/api/exchanges')).body.total, 0);
    assert.equal((await api(sales).put(`/api/exchanges/drafts/${draft.id}`).send(b({ quantity: 3, settlement: { mode: 'CASH', direction: 'CUSTOMER_PAYS', amount: 300, currency: 'Kz', cashboxId: String(cashKz._id) } }))).body.data.quantity, 3);
  });
  it('posting makes a Pending exchange; the draft cannot be posted twice', async () => {
    const r = await api(sales).post(`/api/exchanges/drafts/${draft.id}/post`).send({});
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'Pending');
    assert.match(r.body.data.ref, /^EX-/);
    assert.equal(r.body.data.settlement.applied, false);
    assert.equal((await Cashbox.findById(cashKz._id)).balance, 1000);
    assert.equal((await api(sales).post(`/api/exchanges/drafts/${draft.id}/post`).send({})).status, 409);
    assert.equal((await api(sales).put(`/api/exchanges/drafts/${draft.id}`).send(b())).status, 409);
    draft.exId = r.body.data.id;
  });
  it('completing applies the cash settlement; cancelling reverses it', async () => {
    const r = await api(wh).post(`/api/exchanges/${draft.exId}/complete`).send({});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.settlement.applied, true);
    assert.equal((await Cashbox.findById(cashKz._id)).balance, 1300);
    assert.equal(await stock(outP), 7);
    const m = await CashMove.findOne({ referenceNumber: r.body.data.ref, category: 'EXCHANGE_SETTLEMENT' });
    assert.equal(m.direction, 'IN');
    const c = await api(mgr).post(`/api/exchanges/${draft.exId}/cancel`).send({ reason: 'mistake' });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.equal((await Cashbox.findById(cashKz._id)).balance, 1000);
    assert.equal(await stock(outP), 10);
    assert.equal((await api(admin).get(`/api/exchanges/${draft.exId}`)).body.data.settlement.reversed, true);
  });
  it('balance settlement: customer pays adds debt, we pay reduces debt then makes credit; cancel puts it back', async () => {
    const mk = async (settlement) => (await api(sales).post('/api/exchanges').send(b({ quantity: 1, settlement }))).body.data;
    const e1 = await mk({ mode: 'CUSTOMER_BALANCE', direction: 'CUSTOMER_PAYS', amount: 50, currency: 'USD' });
    assert.equal(e1.settlement.applied, false);
    await api(wh).post(`/api/exchanges/${e1.id}/complete`).send({});
    assert.equal((await seed.getCustomer(admin, cust.id)).balanceUsd, 50);
    const e2 = await mk({ mode: 'CUSTOMER_BALANCE', direction: 'WE_PAY', amount: 80, currency: 'USD' });
    await api(wh).post(`/api/exchanges/${e2.id}/complete`).send({});
    let cc = await seed.getCustomer(admin, cust.id);
    assert.equal(cc.balanceUsd, 0);
    assert.equal(cc.creditUsd, 30);
    assert.equal(cc.balanceKz, 0);
    assert.equal((await api(mgr).post(`/api/exchanges/${e2.id}/cancel`).send({})).status, 200);
    cc = await seed.getCustomer(admin, cust.id);
    assert.equal(cc.balanceUsd, 50);
    assert.equal(cc.creditUsd, 0);
    assert.equal((await api(mgr).post(`/api/exchanges/${e1.id}/cancel`).send({})).status, 200);
    cc = await seed.getCustomer(admin, cust.id);
    assert.equal(cc.balanceUsd, 0);
  });
  it('a cash settlement in another currency than the cashbox is refused, nothing moves', async () => {
    const e = (await api(sales).post('/api/exchanges').send(b({ quantity: 1, settlement: { mode: 'CASH', direction: 'CUSTOMER_PAYS', amount: 10, currency: 'USD', cashboxId: String(cashKz._id) } }))).body.data;
    const r = await api(wh).post(`/api/exchanges/${e.id}/complete`).send({});
    assert.equal(r.status, 400);
    assert.equal((await api(admin).get(`/api/exchanges/${e.id}`)).body.data.status, 'Pending');
    assert.equal(await stock(outP), 10);
  });
  it('discard, and complete:true posts at once', async () => {
    const d1 = (await api(sales).post('/api/exchanges/drafts').send(b({ quantity: 1 }))).body.data;
    assert.equal((await api(sales).post(`/api/exchanges/drafts/${d1.id}/discard`).send({})).body.data.status, 'DISCARDED');
    assert.equal((await api(sales).post(`/api/exchanges/drafts/${d1.id}/post`).send({})).status, 409);
    const d2 = (await api(sales).post('/api/exchanges/drafts').send(b({ quantity: 1 }))).body.data;
    const r = await api(mgr).post(`/api/exchanges/drafts/${d2.id}/post`).send({ complete: true });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'Completed');
    assert.equal((await api(sales).get('/api/exchanges/drafts?status=posted')).body.total >= 2, true);
  });
});
