const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');

// A manual cashbox adjustment is the one cash movement with no document behind it, so it must
// carry a reason, stay with the people allowed to move money, and be readable in the ledger.
let admin, mgr, acc, sales, viewer, box;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  acc = (await makeUser('ACCOUNTANT')).token;
  sales = (await makeUser('SALES')).token;
  viewer = (await makeUser('VIEWER')).token;
  const r = await api(admin).post('/api/cashboxes').send({ name: 'Till USD', currency: 'USD', openingBalance: 100 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  box = r.body.data;
});
after(disconnect);

const adjust = (token, body) => api(token).post(`/api/cashboxes/${box.id}/adjustments`).send(body);
const balance = async () => (await api(admin).get(`/api/cashboxes/${box.id}`)).body.data.balance;

describe('manual cashbox adjustment', () => {
  it('needs a signed-in user with the money permission', async () => {
    assert.equal((await api().post(`/api/cashboxes/${box.id}/adjustments`).send({ direction: 'IN', amount: 5, reason: 'counted' })).status, 401);
    assert.equal((await adjust(acc, { direction: 'IN', amount: 5, reason: 'counted' })).status, 403);
    assert.equal((await adjust(sales, { direction: 'IN', amount: 5, reason: 'counted' })).status, 403);
    assert.equal((await adjust(viewer, { direction: 'IN', amount: 5, reason: 'counted' })).status, 403);
  });

  it('refuses a missing reason, a bad direction and a non-positive amount', async () => {
    assert.equal((await adjust(admin, { direction: 'IN', amount: 5 })).status, 400);
    assert.equal((await adjust(admin, { direction: 'IN', amount: 5, reason: '  ' })).status, 400);
    assert.equal((await adjust(admin, { direction: 'SIDEWAYS', amount: 5, reason: 'counted' })).status, 400);
    assert.equal((await adjust(admin, { direction: 'IN', amount: 0, reason: 'counted' })).status, 400);
    assert.equal((await adjust(admin, { direction: 'IN', amount: -5, reason: 'counted' })).status, 400);
    assert.equal(await balance(), 100, 'nothing moved');
  });

  it('money in raises the balance and lands in the ledger with its own number', async () => {
    const r = await adjust(mgr, { direction: 'IN', amount: 12.5, reason: 'Counted 12.50 more than the ledger', notes: 'evening count' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.match(r.body.data.number, /^ADJ-\d{6}$/);
    assert.equal(r.body.data.cashbox.balance, 112.5);
    assert.equal(r.body.data.movement.direction, 'IN');
    assert.equal(r.body.data.movement.amount, 12.5);
    assert.equal(r.body.data.movement.currency, 'USD');
    assert.equal(r.body.data.movement.category, 'MANUAL_ADJUSTMENT');
    assert.equal(r.body.data.movement.referenceType, 'ADJUSTMENT');
    assert.equal(r.body.data.movement.balanceBefore, 100);
    assert.equal(r.body.data.movement.balanceAfter, 112.5);
    assert.equal(await balance(), 112.5);

    const ledger = await api(admin).get(`/api/cashboxes/${box.id}/movements`);
    const row = ledger.body.data.find((m) => m.reference === r.body.data.number);
    assert.ok(row, 'the adjustment is listed with its ADJ number');
    assert.equal(row.category, 'MANUAL_ADJUSTMENT');
    assert.match(row.description, /evening count/);
  });

  it('money out lowers the balance and is refused beyond what the box holds', async () => {
    const r = await adjust(admin, { direction: 'OUT', amount: 12.5, reason: 'Bank charge taken in cash' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(await balance(), 100);

    const tooMuch = await adjust(admin, { direction: 'OUT', amount: 500, reason: 'Typo in the count' });
    assert.equal(tooMuch.status, 400, JSON.stringify(tooMuch.body));
    assert.equal(await balance(), 100, 'a refused adjustment moves nothing');
  });
});
