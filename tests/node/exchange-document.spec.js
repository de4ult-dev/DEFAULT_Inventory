const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const app = require('../../src/app');
const Cashbox = require('../../src/modules/treasury/cashbox');

let admin, cust, pOut, pIn, boxUsd, boxKz, exUsd, exKz;

const pdf = (id, lang) => request(app)
  .get(`/api/exchanges/${id}/export?lang=${lang}`)
  .set('Authorization', `Bearer ${admin}`)
  .buffer(true)
  .parse((x, cb) => { const c = []; x.on('data', (d) => c.push(d)); x.on('end', () => cb(null, Buffer.concat(c))); });

before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  cust = await seed.customer(admin, { name: 'Exchange Customer', type: 'CREDIT' });
  pOut = await seed.product(admin, { name: 'Lamp', sku: 'LMP-77', currency: 'USD', cost: 30, prices: { cash: 45, credit: 45, wholesale: 45 }, openingStock: 30 });
  pIn = await seed.product(admin, { name: 'Monitor', sku: 'MON-77', currency: 'USD', cost: 100, prices: { cash: 125, credit: 125, wholesale: 125 }, openingStock: 30 });
  boxUsd = await Cashbox.create({ name: 'Exchange USD box', currency: 'USD', balance: 0 });
  boxKz = await Cashbox.create({ name: 'Exchange Kz box', currency: 'Kz', balance: 0 });

  const usd = await api(admin).post('/api/exchanges').send({
    customerId: cust.id, fromProductId: pIn.id, toProductId: pOut.id, quantity: 8, fromQuantity: 2,
    reason: 'swapped', status: 'COMPLETED',
    settlement: { mode: 'CASH', direction: 'CUSTOMER_PAYS', amount: 76.4, currency: 'USD', cashboxId: String(boxUsd._id) },
  });
  assert.equal(usd.status, 201, JSON.stringify(usd.body));
  exUsd = usd.body.data;

  const kz = await api(admin).post('/api/exchanges').send({
    customerId: cust.id, fromProductId: pIn.id, toProductId: pOut.id, quantity: 1, fromQuantity: 1,
    status: 'COMPLETED',
    settlement: { mode: 'CASH', direction: 'CUSTOMER_PAYS', amount: 5000, currency: 'Kz', cashboxId: String(boxKz._id) },
  });
  assert.equal(kz.status, 201, JSON.stringify(kz.body));
  exKz = kz.body.data;
});
after(disconnect);

describe('exchange detail: what the frame shows as cards', () => {
  it('returns the two sides, the difference and the cashbox effect', async () => {
    const r = await api(admin).get(`/api/exchanges/${exUsd.id}`);
    assert.equal(r.status, 200);
    const d = r.body.data;
    // Today both sides are valued at the value of the goods we give (8 x 30 = 240): the equal-value
    // behaviour the built exchange has. 0058 replaces it with the frame's own unit prices per side.
    assert.deepEqual(d.difference.takenBack, { usd: 240, kz: 0 });
    assert.deepEqual(d.difference.given, { usd: 240, kz: 0 });
    // The agreed difference is what the customer pays, in its own currency.
    assert.deepEqual(d.difference.paidByCustomer, { usd: 76.4, kz: 0 });
    assert.equal(d.cashboxEffect.cashbox, 'Exchange USD box');
    assert.equal(d.cashboxEffect.amount, 76.4);
    assert.equal(d.cashboxEffect.currency, 'USD');
    assert.deepEqual(d.stockEffect, [{ product: 'Lamp', qty: -8 }, { product: 'Monitor', qty: 2 }]);
    assert.ok(d.warehouse, 'the main warehouse is named on the detail');
  });

  it('keeps a Kwanza difference in Kwanza and leaves the dollar side at zero', async () => {
    const r = await api(admin).get(`/api/exchanges/${exKz.id}`);
    assert.equal(r.status, 200);
    const d = r.body.data;
    assert.deepEqual(d.difference.paidByCustomer, { usd: 0, kz: 5000 });
    assert.equal(d.cashboxEffect.currency, 'Kz');
    assert.equal(d.cashboxEffect.amount, 5000);
  });
});

describe('exchange document', () => {
  it('prints in both languages', async () => {
    for (const lang of ['en', 'ar']) {
      const res = await pdf(exUsd.id, lang);
      assert.equal(res.status, 200);
      assert.equal(res.headers['content-type'], 'application/pdf');
      assert.equal(res.headers['content-language'], lang);
      assert.ok(res.body.length > 5000, 'a real PDF came back');
      assert.equal(res.body.subarray(0, 4).toString(), '%PDF');
    }
  });

  it('prints as a spreadsheet too', async () => {
    const res = await request(app)
      .get(`/api/exchanges/${exUsd.id}/export?format=xlsx&lang=en`)
      .set('Authorization', `Bearer ${admin}`)
      .buffer(true)
      .parse((x, cb) => { const c = []; x.on('data', (d) => c.push(d)); x.on('end', () => cb(null, Buffer.concat(c))); });
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /spreadsheetml/);
  });

  it('answers 404 for an exchange that is not there', async () => {
    const res = await pdf('6b11ecaeeb1b829ef5a1a1f8', 'en');
    assert.equal(res.status, 404);
  });
});

describe('sharing an exchange', () => {
  it('mints a share link and a WhatsApp link', async () => {
    const r = await api(admin).post('/api/shares').send({ type: 'EXCHANGE', id: exUsd.id });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.match(r.body.data.url, /^https?:\/\/.+\/api\/shares\/public\//);
    assert.match(r.body.data.whatsappUrl, /^https:\/\/wa\.me\/\?text=/);
  });
});
