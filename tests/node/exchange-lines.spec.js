const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');

let admin, cust, box, pA, pB, pC, pD;

before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  cust = await seed.customer(admin, { name: 'Lines Customer', type: 'CREDIT' });
  // Two products we give (A, B) and two the customer hands back (C, D).
  pA = await seed.product(admin, { name: 'Lamp', sku: 'LMP-90', currency: 'USD', cost: 30, prices: { cash: 45, credit: 45, wholesale: 45 }, openingStock: 40 });
  pB = await seed.product(admin, { name: 'Cable', sku: 'CBL-90', currency: 'USD', cost: 4, prices: { cash: 10, credit: 10, wholesale: 10 }, openingStock: 40 });
  pC = await seed.product(admin, { name: 'Monitor', sku: 'MON-90', currency: 'USD', cost: 100, prices: { cash: 125, credit: 125, wholesale: 125 }, openingStock: 40 });
  pD = await seed.product(admin, { name: 'Keyboard', sku: 'KEY-90', currency: 'USD', cost: 12, prices: { cash: 20, credit: 20, wholesale: 20 }, openingStock: 40 });
  box = await Cashbox.create({ name: 'Lines USD box', currency: 'USD', balance: 0 });
});
after(disconnect);

const stock = async (p) => { const g = await seed.getProduct(admin, p.id); return { available: g.stock, damaged: g.damaged }; };

describe('a multi-line exchange', () => {
  it('takes several lines on each side, each with its own unit price and line total', async () => {
    const r = await api(admin).post('/api/exchanges').send({
      customerId: cust.id,
      givenLines: [
        { productId: pA.id, quantity: 2, unitPrice: 45 },
        { productId: pB.id, quantity: 3, unitPrice: 10 },
      ],
      takenLines: [
        { productId: pC.id, quantity: 1, unitPrice: 125 },
        { productId: pD.id, quantity: 2, unitPrice: 20, stockBucket: 'DAMAGED' },
      ],
      status: 'COMPLETED',
      reason: 'two lines each way',
      settlement: { mode: 'CASH', direction: 'CUSTOMER_PAYS', amount: 45, currency: 'USD', cashboxId: String(box._id) },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const d = r.body.data;

    assert.equal(d.givenLines.length, 2);
    assert.equal(d.takenLines.length, 2);
    assert.deepEqual(d.givenLines.map((l) => [l.nameSnapshot, l.quantity, l.unitPrice, l.totalValue]), [
      ['Lamp', 2, 45, 90], ['Cable', 3, 10, 30],
    ]);
    assert.deepEqual(d.takenLines.map((l) => [l.nameSnapshot, l.quantity, l.unitPrice, l.totalValue]), [
      ['Monitor', 1, 125, 125], ['Keyboard', 2, 20, 40],
    ]);
    // The taken-back keyboard goes to the damaged bucket, and says so.
    assert.equal(d.takenLines[1].stockBucket, 'DAMAGED');
  });

  it('values each side at its own prices and shows the difference per currency', async () => {
    const list = await api(admin).get('/api/exchanges?search=two lines each way');
    assert.equal(list.status, 200);
    const id = list.body.data[0].id;
    const r = await api(admin).get(`/api/exchanges/${id}`);
    assert.equal(r.status, 200);
    const d = r.body.data;
    assert.deepEqual(d.difference.given, { usd: 120, kz: 0 });      // 90 + 30
    assert.deepEqual(d.difference.takenBack, { usd: 165, kz: 0 });  // 125 + 40
    // The agreed settlement is what the customer pays, in its own currency.
    assert.deepEqual(d.difference.paidByCustomer, { usd: 45, kz: 0 });
    assert.equal(d.cashboxEffect.amount, 45);
  });

  it('moves stock for every line, and puts the damaged line in the damaged bucket', async () => {
    const a = await stock(pA); const b = await stock(pB);
    const c = await stock(pC); const d = await stock(pD);
    assert.equal(a.available, 38, 'two lamps left us');
    assert.equal(b.available, 37, 'three cables left us');
    assert.equal(c.available, 41, 'one monitor came back');
    assert.equal(d.damaged, 2, 'the keyboard went to damaged');
    assert.equal(d.available, 40, 'the damaged keyboard did not land in available');
  });

  it('refuses a line with no quantity and a side with no lines', async () => {
    const noQty = await api(admin).post('/api/exchanges').send({
      givenLines: [{ productId: pA.id, quantity: 0 }], takenLines: [{ productId: pC.id, quantity: 1 }],
    });
    assert.equal(noQty.status, 400);
    const empty = await api(admin).post('/api/exchanges').send({
      givenLines: [], takenLines: [{ productId: pC.id, quantity: 1 }],
    });
    assert.equal(empty.status, 400);
  });

  it('prints one row per line on each side', async () => {
    const list = await api(admin).get('/api/exchanges?search=two lines each way');
    const id = list.body.data[0].id;
    const request = require('supertest');
    const app = require('../../src/app');
    for (const lang of ['en', 'ar']) {
      const res = await request(app).get(`/api/exchanges/${id}/export?lang=${lang}`)
        .set('Authorization', `Bearer ${admin}`)
        .buffer(true)
        .parse((x, cb) => { const ch = []; x.on('data', (v) => ch.push(v)); x.on('end', () => cb(null, Buffer.concat(ch))); });
      assert.equal(res.status, 200);
      assert.equal(res.body.subarray(0, 4).toString(), '%PDF');
      assert.ok(res.body.length > 5000);
    }
  });
});

describe('drafts with lines and the migration', () => {
  it('saves a draft with several lines and posts it as a multi-line exchange', async () => {
    const created = await api(admin).post('/api/exchanges/drafts').send({
      customerId: cust.id,
      givenLines: [{ productId: pA.id, quantity: 1, unitPrice: 45 }, { productId: pB.id, quantity: 2, unitPrice: 10 }],
      takenLines: [{ productId: pC.id, quantity: 1, unitPrice: 125 }],
      reason: 'draft with lines',
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const d = created.body.data;
    assert.equal(d.givenLines.length, 2);
    assert.equal(d.takenLines.length, 1);
    // The old single fields are still filled from the first line of each side.
    assert.equal(d.toProductId, pA.id);
    assert.equal(d.fromProductId, pC.id);

    const posted = await api(admin).post(`/api/exchanges/drafts/${d.id}/post`).send({});
    assert.equal(posted.status, 201, JSON.stringify(posted.body));
    const x = posted.body.data;
    assert.equal(x.givenLines.length, 2);
    assert.equal(x.takenLines.length, 1);
    assert.equal(x.rawStatus, 'PENDING');
  });

  it('migrates an exchange made before lines existed, and is safe to run twice', async () => {
    const ProductExchange = require('../../src/modules/exchanges/productExchange');
    const { run } = require('../../scripts/migrate-exchange-lines');
    const legacy = await ProductExchange.create({
      number: 'EX-LEGACY-1', status: 'POSTED', date: new Date('2026-01-05'),
      outgoing: { productId: pA.id, skuSnapshot: 'LMP-90', nameSnapshot: 'Lamp', stockBucket: 'AVAILABLE', quantity: 1, unitCost: 30, currency: 'USD', totalValue: 30 },
      incoming: { productId: pC.id, skuSnapshot: 'MON-90', nameSnapshot: 'Monitor', stockBucket: 'AVAILABLE', quantity: 1, unitCost: 100, currency: 'USD', totalValue: 100 },
    });
    const first = await run({ log: () => {} });
    assert.ok(first.exchanges >= 1);
    const after = await ProductExchange.findById(legacy._id).lean();
    assert.equal(after.outgoingLines.length, 1);
    assert.equal(after.incomingLines.length, 1);
    assert.equal(after.outgoingLines[0].totalValue, 30, 'the stored total is untouched');
    assert.equal(after.incomingLines[0].totalValue, 100, 'the stored total is untouched');
    assert.equal(after.outgoingLines[0].unitPrice, null, 'an old line has no price, so it keeps printing at cost');
    const second = await run({ log: () => {} });
    assert.equal(second.exchanges, 0, 'nothing left to migrate');
  });
});
