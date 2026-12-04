const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');
const { recordCashMovement } = require('../../src/modules/treasury/treasury.service');

let admin, box, user;
before(async () => {
  await connect();
  user = await makeUser('SUPER_ADMIN');
  admin = user.token;
  box = await Cashbox.create({ name: 'Movements box', currency: 'Kz', balance: 1000 });
});
after(disconnect);

describe('cashbox movements report', () => {
  it('opens with the balance the box had at the start and closes with the balance now', async () => {
    await recordCashMovement({ cashboxId: box._id, direction: 'IN', amount: 300, currency: 'Kz', category: 'CUSTOMER_COLLECTION', referenceType: 'CUSTOMER', referenceNumber: 'M-IN', performedBy: user.user._id });
    await recordCashMovement({ cashboxId: box._id, direction: 'OUT', amount: 100, currency: 'Kz', category: 'EXPENSE', referenceType: 'EXPENSE', referenceNumber: 'M-OUT', performedBy: user.user._id });
    const r = await api(admin).get(`/api/reports/cashbox-movements?cashboxId=${String(box._id)}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const g = r.body.cashboxes.find((c) => c.cashboxId === String(box._id));
    assert.ok(g, 'the box is in the report');
    assert.equal(g.opening, 1000, 'the box started at 1,000 Kz');
    assert.equal(g.in, 300);
    assert.equal(g.out, 100);
    assert.equal(g.closing, 1200, 'and holds 1,200 Kz now');
    assert.equal(r.body.totals.openingKz, 1000);
    assert.equal(r.body.totals.closingKz, 1200);
  });

  it('names the user behind each movement', async () => {
    const r = await api(admin).get(`/api/reports/cashbox-movements?cashboxId=${String(box._id)}`);
    const row = r.body.data.find((m) => m.referenceNumber === 'M-IN');
    assert.ok(row.user, 'the movement says who recorded it');
  });

  it('keeps the two currencies apart in the totals', async () => {
    const usd = await Cashbox.create({ name: 'Movements USD box', currency: 'USD', balance: 50 });
    await recordCashMovement({ cashboxId: usd._id, direction: 'IN', amount: 25, currency: 'USD', category: 'CUSTOMER_COLLECTION', referenceType: 'CUSTOMER', referenceNumber: 'M-USD' });
    const r = await api(admin).get('/api/reports/cashbox-movements');
    assert.equal(r.body.totals.inUsd, 25);
    assert.equal(r.body.totals.inKz, 300);
    assert.equal(r.body.totals.closingUsd, 75);
    assert.equal(r.body.totals.closingKz, 1200);
  });
});
