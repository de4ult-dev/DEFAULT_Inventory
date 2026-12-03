// The dashboard frame's cards and its "needs attention" panel: the numbers the page shows come from the summary
// and the overview, so they are checked here against data this file creates.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Collection = require('../../src/modules/collections/collection');
const Container = require('../../src/modules/container/containers');
const Cashbox = require('../../src/modules/treasury/cashbox');

let admin, cust, prod, sup, boxUsd, boxKz;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  cust = await seed.customer(admin, { type: 'CREDIT' });
  sup = await seed.supplier(admin, { name: 'Card Supplier' });
  prod = await seed.product(admin, { openingStock: 4, prices: { cash: 10, credit: 12, wholesale: 8 } });
  boxUsd = await Cashbox.create({ name: 'Card box USD', currency: 'USD', balance: 0 });
  boxKz = await Cashbox.create({ name: 'Card box Kz', currency: 'Kz', balance: 0 });
});
after(disconnect);

describe('dashboard summary: the collections card', () => {
  it('counts what reached the cashboxes and what came off the debt, each currency on its own', async () => {
    await Collection.create({
      number: 'RCT-CARD-1', customerId: cust.id, cashboxId: boxUsd._id, paymentCurrency: 'USD', cashboxCurrency: 'USD', debtCurrency: 'USD',
      originalAmount: 100, exchangeRate: 1, settledAmount: 100, cashboxAmount: 100, date: new Date(),
    });
    await Collection.create({
      number: 'RCT-CARD-2', customerId: cust.id, cashboxId: boxKz._id, paymentCurrency: 'Kz', cashboxCurrency: 'Kz', debtCurrency: 'Kz',
      originalAmount: 5000, exchangeRate: 1, settledAmount: 5000, cashboxAmount: 5000, date: new Date(),
    });
    // a cancelled receipt is not money received
    await Collection.create({
      number: 'RCT-CARD-3', customerId: cust.id, cashboxId: boxUsd._id, paymentCurrency: 'USD', cashboxCurrency: 'USD', debtCurrency: 'USD',
      originalAmount: 999, exchangeRate: 1, settledAmount: 999, cashboxAmount: 999, date: new Date(), status: 'CANCELLED',
    });
    const b = (await api(admin).get('/api/dashboard/summary')).body;
    assert.equal(b.success, true);
    assert.equal(b.data.collections.count, 2);
    assert.equal(b.data.collections.received.usd, 100);
    assert.equal(b.data.collections.received.kz, 5000);
    assert.equal(b.data.collections.debtSettled.usd, 100);
    assert.equal(b.data.collections.debtSettled.kz, 5000);
  });

  it('the summary keeps the cards it already had', async () => {
    const b = (await api(admin).get('/api/dashboard/summary')).body.data;
    for (const k of ['cashBalances', 'customerReceivables', 'supplierPayables', 'sales', 'expenses', 'inventoryValuation']) {
      assert.ok(b[k] !== undefined, `${k} is still there`);
    }
  });
});

describe('dashboard overview: the needs attention panel', () => {
  it('counts the containers still awaiting receipt, not the received or cancelled ones', async () => {
    const base = { supplierId: sup.id, items: [{ productId: prod.id, quantity: 1, fobUnitCost: 1, fobCurrency: 'USD' }] };
    await Container.create({ ...base, code: 'CARD-INT', status: 'IN_TRANSIT' });
    await Container.create({ ...base, code: 'CARD-PORT', status: 'AT_PORT' });
    await Container.create({ ...base, code: 'CARD-RECV', status: 'RECEIVED' });
    await Container.create({ ...base, code: 'CARD-CANC', status: 'CANCELLED' });
    const b = (await api(admin).get('/api/dashboard')).body;
    assert.equal(b.data.needsAttention.containersAwaitingReceipt, 2);
    assert.equal(b.data.needsAttention.itemsBelowMinimumStock, b.data.stats.productsInStock.lowStock);
  });
});
