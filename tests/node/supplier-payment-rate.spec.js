const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');
const CashMove = require('../../src/modules/treasury/cashMove');

let admin, product, boxKz;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  product = await seed.product(admin, { openingStock: 0, cost: 0 });
  boxKz = await Cashbox.create({ name: 'Rate Kz box', currency: 'Kz', balance: 500000 });
});
after(disconnect);

// An external supplier that owes 100 USD from a container order, and the order itself.
async function supplierOwingUsd(qty = 4, unitCost = 25) {
  const s = await seed.supplier(admin, { type: 'EXTERNAL' });
  const c = await api(admin).post('/api/containers').send({ supplierId: s.id, items: [{ productId: product.id, quantity: qty, unitCost }] });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  return { supplier: s, order: c.body.data };
}
const pay = (body) => api(admin).post('/api/supplier-payments').send(body);
const owedUsd = async (s) => (await seed.getSupplier(admin, s.id)).balanceUsd;
const boxBalance = async (b) => (await Cashbox.findById(b._id)).balance;

describe('supplier payment in the other currency at a rate', () => {
  it('settles a USD debt from a Kz cashbox and leaves the balances apart', async () => {
    const { supplier, order } = await supplierOwingUsd();
    const r = await pay({ supplierId: supplier.id, cashboxId: String(boxKz._id), amount: 120000, settleCurrency: 'USD', rate: 1200, orderId: order.id, reference: 'TRF-1' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.currency, 'Kz', 'what left the cashbox');
    assert.equal(r.body.data.amount, 120000);
    assert.equal(r.body.data.settleCurrency, 'USD', 'what came off the debt');
    assert.equal(r.body.data.settledAmount, 100);
    assert.equal(r.body.data.rate, 1200);
    assert.equal(r.body.data.orderId, order.id);
    assert.equal(r.body.data.reference, 'TRF-1');
    assert.equal(await owedUsd(supplier), 0, 'the USD debt is settled');
    assert.equal((await seed.getSupplier(admin, supplier.id)).balanceKz, 0, 'nothing invented in Kz');
    assert.equal(await boxBalance(boxKz), 380000);
    const moves = await CashMove.find({ referenceNumber: r.body.data.number }).lean();
    assert.equal(moves.length, 1);
    assert.equal(moves[0].currency, 'Kz');
    assert.equal(moves[0].direction, 'OUT');
    assert.equal(moves[0].amount, 120000);
  });

  it('needs a rate when the currencies differ', async () => {
    const { supplier } = await supplierOwingUsd();
    const r = await pay({ supplierId: supplier.id, cashboxId: String(boxKz._id), amount: 120000, settleCurrency: 'USD' });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.match(r.body.message, /rate/i);
  });

  it('refuses to settle more than is owed instead of inventing an advance', async () => {
    const { supplier } = await supplierOwingUsd();
    const r = await pay({ supplierId: supplier.id, cashboxId: String(boxKz._id), amount: 240000, settleCurrency: 'USD', rate: 1200 });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.match(r.body.message, /only 100 USD is owed/);
    assert.equal(await owedUsd(supplier), 100, 'nothing moved');
  });

  it('stops when the cashbox does not hold that much', async () => {
    const { supplier } = await supplierOwingUsd();
    const small = await Cashbox.create({ name: 'Small Kz box', currency: 'Kz', balance: 1000 });
    const r = await pay({ supplierId: supplier.id, cashboxId: String(small._id), amount: 120000, settleCurrency: 'USD', rate: 1200 });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.match(r.body.message, /Insufficient balance/i);
    assert.equal(await owedUsd(supplier), 100);
  });

  it('checks the order belongs to the supplier and is in the debt currency', async () => {
    const { supplier } = await supplierOwingUsd();
    const other = await supplierOwingUsd();
    const r1 = await pay({ supplierId: supplier.id, cashboxId: String(boxKz._id), amount: 120000, settleCurrency: 'USD', rate: 1200, orderId: other.order.id });
    assert.equal(r1.status, 400, JSON.stringify(r1.body));
    assert.match(r1.body.message, /another supplier/);

    const local = await seed.supplier(admin, { type: 'LOCAL' });
    await api(admin).post('/api/purchases/local').send({ supplierId: local.id, items: [{ productId: product.id, quantity: 1, unitCost: 50 }] });
    const kzOrder = (await api(admin).get(`/api/containers?supplierId=${local.id}`)).body.data[0];
    assert.equal(kzOrder, undefined, 'a local purchase is not a container order');
    const r2 = await pay({ supplierId: local.id, cashboxId: String(boxKz._id), amount: 60000, settleCurrency: 'USD', rate: 1200, orderId: '64b000000000000000000000' });
    assert.equal(r2.status, 404, JSON.stringify(r2.body));
  });

  it('cancelling gives the Kz back and the USD debt again', async () => {
    const { supplier } = await supplierOwingUsd();
    const before = await boxBalance(boxKz);
    const r = await pay({ supplierId: supplier.id, cashboxId: String(boxKz._id), amount: 60000, settleCurrency: 'USD', rate: 1200 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(await owedUsd(supplier), 50);
    const c = await api(admin).post(`/api/supplier-payments/${r.body.data.id}/cancel`).send({ reason: 'test' });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.equal(await owedUsd(supplier), 100, 'the USD debt is owed again');
    assert.equal(await boxBalance(boxKz), before, 'the Kz is back in the box');
  });

  it('keeps a same-currency payment exactly as it was', async () => {
    const { supplier } = await supplierOwingUsd();
    const usdBox = await Cashbox.create({ name: 'Rate USD box', currency: 'USD', balance: 200 });
    const r = await pay({ supplierId: supplier.id, cashboxId: String(usdBox._id), amount: 100 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.currency, 'USD');
    assert.equal(r.body.data.settleCurrency, 'USD');
    assert.equal(r.body.data.settledAmount, 100);
    assert.equal(r.body.data.rate, null);
    assert.equal(await owedUsd(supplier), 0);
  });

  it('shows the settled amount on the supplier statement, not the Kz paid', async () => {
    const { supplier } = await supplierOwingUsd();
    const r = await pay({ supplierId: supplier.id, cashboxId: String(boxKz._id), amount: 60000, settleCurrency: 'USD', rate: 1200 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const st = (await api(admin).get(`/api/suppliers/${supplier.id}/statement`)).body;
    const line = st.data.find((e) => e.entryType === 'PAYMENT' && e.referenceNumber === r.body.data.number);
    assert.equal(line.currency, 'USD');
    assert.equal(line.amount, 50, 'the debt currency, at the rate');
    assert.equal(line.paidIn, 'Kz');
    assert.equal(line.paidAmount, 60000);
    assert.equal(st.summary.closingBalance.usd, 50);
  });
});
