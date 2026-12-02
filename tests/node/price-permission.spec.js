const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const { canOverridePrice } = require('../../src/shared/utils/pricePermission');
const { createInvoice } = require('../../src/modules/invoices/invoice.service');
const { createReturnInvoice } = require('../../src/modules/returns/returns.service');

let admin, sales, mgr, cust, prod;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  sales = (await makeUser('SALES')).token;
  cust = await seed.customer(admin, { type: 'CREDIT' });
  prod = await seed.product(admin, { openingStock: 50, prices: { cash: 5, credit: 6, wholesale: 4 } });
});
after(disconnect);

const status = async (p) => { try { await p; return 200; } catch (e) { return e.statusCode || 500; } };
const inv = (extra) => createInvoice({
  customerId: cust.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 1, unitPrice: 1 }], ...extra,
});
const ret = (extra) => createReturnInvoice({
  items: [{ productId: prod.id, quantity: 1, unitPrice: 1 }], ...extra,
});

describe('price override: role only', () => {
  it('canOverridePrice allows only SUPER_ADMIN and MANAGER', () => {
    assert.equal(canOverridePrice('SUPER_ADMIN'), true);
    assert.equal(canOverridePrice('MANAGER'), true);
    for (const r of ['SALES', 'ACCOUNTANT', 'WAREHOUSE', 'VIEWER', 'ADMIN', 'manager', '', null, undefined, {}, ['MANAGER']]) {
      assert.equal(canOverridePrice(r), false, String(r));
    }
  });

  it('invoice: a caller flag or permissions list cannot grant the override', async () => {
    assert.equal(await status(inv({ userRole: 'SALES' })), 403);
    assert.equal(await status(inv({ userRole: 'SALES', allowCustomPrice: true })), 403);
    assert.equal(await status(inv({ userRole: null, allowCustomPrice: true, permissions: ['OVERRIDE_PRICE', 'SET_UNIT_PRICE'] })), 403);
    assert.equal(await status(inv({ userRole: 'ADMIN' })), 403);
  });
  it('invoice: MANAGER and SUPER_ADMIN can still set a custom price', async () => {
    assert.equal(await status(inv({ userRole: 'MANAGER' })), 200);
    assert.equal(await status(inv({ userRole: 'SUPER_ADMIN' })), 200);
  });
  it('invoice: normal price-list sale works for any role', async () => {
    const r = await createInvoice({ customerId: cust.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 1 }], userRole: 'SALES' });
    assert.equal(r.invoice.totals.usd, 6);
  });

  it('return: a caller flag or permissions list cannot grant the override', async () => {
    assert.equal(await status(ret({ userRole: 'SALES' })), 403);
    assert.equal(await status(ret({ userRole: 'SALES', allowCustomPrice: true })), 403);
    assert.equal(await status(ret({ userRole: null, allowCustomPrice: true, permissions: ['OVERRIDE_PRICE'] })), 403);
  });
  it('return: MANAGER can still set a custom price', async () => {
    assert.equal(await status(ret({ userRole: 'MANAGER' })), 200);
  });

  it('transfer API: body flags cannot grant a custom unitPrice', async () => {
    const base = { customerId: cust.id, productId: prod.id, quantity: 1, unitPrice: 1 };
    for (const extra of [{ allowCustomPrice: true }, { userRole: 'MANAGER' }, { role: 'SUPER_ADMIN' }, { permissions: ['OVERRIDE_PRICE'] }]) {
      assert.equal((await api(sales).post('/api/transfers').send({ ...base, ...extra })).status, 403, JSON.stringify(extra));
    }
    assert.equal((await api(mgr).post('/api/transfers').send(base)).status, 201);
  });
  it('transfer complete: a body flag cannot let a SALES user complete a custom-priced transfer', async () => {
    const t = (await api(mgr).post('/api/transfers').send({ customerId: cust.id, productId: prod.id, quantity: 1, unitPrice: 1 })).body.data;
    const r = await api(sales).post(`/api/transfers/${t.id}/complete`).send({ allowCustomPrice: true, userRole: 'MANAGER', permissions: ['OVERRIDE_PRICE'] });
    assert.equal(r.status, 403, JSON.stringify(r.body));
    const ok = await api(mgr).post(`/api/transfers/${t.id}/complete`).send({});
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
  });
});
