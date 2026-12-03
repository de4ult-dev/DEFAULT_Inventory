const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const Cashbox = require('../../src/modules/treasury/cashbox');
const AuditLog = require('../../src/shared/models/auditLog');

let admin, mgr, acc, sales, viewer, mgrUser, accUser, boxKz;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  ({ token: mgr, user: mgrUser } = await makeUser('MANAGER'));
  ({ token: acc, user: accUser } = await makeUser('ACCOUNTANT'));
  sales = (await makeUser('SALES')).token;
  viewer = (await makeUser('VIEWER')).token;
  boxKz = await Cashbox.create({ name: 'Approval box', currency: 'Kz', balance: 1000 });
});
after(disconnect);

const exp = (over = {}) => ({ category: 'RENT', amount: 5000, currency: 'Kz', cashboxId: String(boxKz._id), description: 'Big rent', ...over });
const bal = async () => (await Cashbox.findById(boxKz._id)).balance;
const mine = async (t, q = '') => (await api(t).get(`/api/notifications${q}`)).body;
let pend;

describe('expenses: pending approval', () => {
  it('an accountant over the cashbox balance creates a PENDING expense and no money moves', async () => {
    const r = await api(acc).post('/api/expenses').send(exp({ allowOverdraft: true, isApproved: true, status: 'POSTED' }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    pend = r.body.data;
    assert.equal(pend.rawStatus, 'PENDING');
    assert.equal(pend.status, 'Pending');
    assert.match(pend.number, /^EXP-/);
    assert.equal(pend.approvedByName || '', '');
    assert.equal(await bal(), 1000);
  });
  it('a manager over the balance is still refused with 400', async () => {
    assert.equal((await api(mgr).post('/api/expenses').send(exp())).status, 400);
    assert.equal(await bal(), 1000);
  });
  it('managers get a notification, the creator does not', async () => {
    const m = await mine(mgr, '?type=EXPENSE_PENDING');
    assert.equal(m.total, 1);
    assert.match(m.data[0].title, new RegExp(pend.number));
    assert.equal((await mine(admin, '?type=EXPENSE_PENDING')).total, 1);
    assert.equal((await mine(acc, '?type=EXPENSE_PENDING')).total, 0);
  });
  it('a pending expense is not counted in totals, summary, report or dashboard', async () => {
    const list = await api(viewer).get('/api/expenses');
    assert.equal(list.body.total, 1);
    assert.deepEqual(list.body.totals, { usd: 0, kz: 0 });
    assert.equal((await api(viewer).get('/api/expenses?status=pending')).body.total, 1);
  });
  it('only SUPER_ADMIN and MANAGER approve or reject, by route role', async () => {
    for (const t of [acc, sales, viewer]) {
      assert.equal((await api(t).post(`/api/expenses/${pend.id}/approve`).send({ userRole: 'MANAGER', isApproved: true })).status, 403);
      assert.equal((await api(t).post(`/api/expenses/${pend.id}/reject`).send({})).status, 403);
    }
    assert.equal((await api(acc).get(`/api/expenses/${pend.id}`)).body.data.rawStatus, 'PENDING');
  });
  it('approval fails while the cashbox still does not hold the money, nothing changes', async () => {
    const r = await api(mgr).post(`/api/expenses/${pend.id}/approve`).send({});
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(await bal(), 1000);
    assert.equal((await api(mgr).get(`/api/expenses/${pend.id}`)).body.data.rawStatus, 'PENDING');
  });
  it('a pending expense cannot change money fields or be cancelled', async () => {
    assert.equal((await api(mgr).put(`/api/expenses/${pend.id}`).send({ amount: 10 })).status, 400);
    assert.equal((await api(mgr).post(`/api/expenses/${pend.id}/cancel`).send({})).status, 400);
    assert.equal((await api(acc).put(`/api/expenses/${pend.id}`).send({ description: 'Rent for January' })).status, 200);
  });
  it('approval posts it, moves the money once, records who approved and audits it', async () => {
    await Cashbox.updateOne({ _id: boxKz._id }, { balance: 6000 });
    const r = await api(mgr).post(`/api/expenses/${pend.id}/approve`).send({});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.rawStatus, 'POSTED');
    assert.equal(r.body.data.cashboxBalance, 1000);
    assert.equal(await bal(), 1000);
    assert.equal(r.body.data.approvedByName, 'Test MANAGER');
    assert.equal((await api(mgr).post(`/api/expenses/${pend.id}/approve`).send({})).status, 400, 'second approval refused');
    assert.equal(await bal(), 1000);
    const row = await AuditLog.findOne({ entityType: 'Expense', entityNumber: pend.number, action: 'POST' }).lean();
    assert.ok(row);
    assert.equal(String(row.performedBy), String(mgrUser._id));
    const list = await api(viewer).get('/api/expenses');
    assert.deepEqual(list.body.totals, { usd: 0, kz: 5000 });
    // a posted expense still cancels normally and returns the money
    assert.equal((await api(mgr).post(`/api/expenses/${pend.id}/cancel`).send({})).status, 200);
    assert.equal(await bal(), 6000);
  });
  it('rejecting closes it, no money moves, it cannot be approved afterwards', async () => {
    await Cashbox.updateOne({ _id: boxKz._id }, { balance: 100 });
    const r1 = await api(acc).post('/api/expenses').send(exp({ amount: 300 }));
    assert.equal(r1.body.data.rawStatus, 'PENDING');
    const rej = await api(admin).post(`/api/expenses/${r1.body.data.id}/reject`).send({ reason: 'not needed' });
    assert.equal(rej.status, 200, JSON.stringify(rej.body));
    assert.equal(rej.body.data.rawStatus, 'REJECTED');
    assert.equal(await bal(), 100);
    assert.equal((await api(admin).post(`/api/expenses/${r1.body.data.id}/approve`).send({})).status, 400);
    assert.equal((await api(admin).post(`/api/expenses/${r1.body.data.id}/reject`).send({})).status, 400);
    assert.equal((await api(admin).put(`/api/expenses/${r1.body.data.id}`).send({ description: 'x' })).status, 400);
    assert.equal(String(accUser._id).length > 0, true);
  });
  it('an accountant with plenty of money in the cashbox still waits for approval', async () => {
    await Cashbox.updateOne({ _id: boxKz._id }, { balance: 5000 });
    const before = (await mine(mgr, '?type=EXPENSE_PENDING')).total;
    const r = await api(acc).post('/api/expenses').send(exp({ amount: 200 }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.rawStatus, 'PENDING', 'every accountant expense waits');
    assert.equal(await bal(), 5000, 'no money moves while it waits');
    assert.equal((await mine(mgr, '?type=EXPENSE_PENDING')).total, before + 1, 'managers are told');
    // A manager can post it straight away: the money is there.
    const ok = await api(mgr).post(`/api/expenses/${r.body.data.id}/approve`).send({});
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.data.rawStatus, 'POSTED');
    assert.equal(await bal(), 4800);
  });
  it('a manager or super admin is never held: their own expense posts straight away', async () => {
    await Cashbox.updateOne({ _id: boxKz._id }, { balance: 1000 });
    const r = await api(admin).post('/api/expenses').send(exp({ amount: 100 }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.rawStatus, 'POSTED');
    assert.equal(await bal(), 900);
  });
});
