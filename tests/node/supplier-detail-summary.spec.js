const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');

let admin, product;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  product = await seed.product(admin, { openingStock: 0, cost: 0 });
});
after(disconnect);

const newSupplier = (name, extra = {}) => api(admin).post('/api/suppliers').send({ name, ...extra });
const detail = async (id) => (await api(admin).get(`/api/suppliers/${id}`)).body.data;

describe('supplier form fields', () => {
  it('keeps the email, tax number and contact person the form sends', async () => {
    const r = await newSupplier('Contact Supplier', { email: 'Buyer@Example.COM', taxNumber: '5412345678', contactPerson: 'Mona Adel' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.email, 'buyer@example.com', 'email is stored lowercased');
    assert.equal(r.body.data.taxNumber, '5412345678');
    assert.equal(r.body.data.contactPerson, 'Mona Adel');
    const d = await detail(r.body.data.id);
    assert.equal(d.taxNumber, '5412345678');
    assert.equal(d.contactPerson, 'Mona Adel');
  });

  it('changes them on the edit form', async () => {
    const s = (await newSupplier('Editable Supplier')).body.data;
    const r = await api(admin).put(`/api/suppliers/${s.id}`).send({ taxNumber: '999', contactPerson: 'Karim', email: 'K@Example.com' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.taxNumber, '999');
    assert.equal(r.body.data.contactPerson, 'Karim');
    assert.equal(r.body.data.email, 'k@example.com');
  });
});

describe('supplier detail page', () => {
  it('starts with an empty summary and nothing locked', async () => {
    const s = (await newSupplier('Fresh Supplier')).body.data;
    const d = await detail(s.id);
    assert.deepEqual(d.summary.owed, { usd: 0, kz: 0 });
    assert.equal(d.summary.openContainerOrders, 0);
    assert.equal(d.summary.lastPayment, null);
    assert.equal(d.summary.openingBalanceLocked, false, 'a supplier with no movements can still take an opening balance');
    assert.deepEqual(d.recentActivity, []);
  });

  it('counts open container orders and lists them with the running balance', async () => {
    const s = (await newSupplier('Order Supplier', { type: 'EXTERNAL' })).body.data;
    const c = await api(admin).post('/api/containers').send({ supplierId: s.id, items: [{ productId: product.id, quantity: 10, unitCost: 12 }] });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    const d = await detail(s.id);
    assert.equal(d.summary.openContainerOrders, 1);
    assert.equal(d.summary.owed.usd, 120, 'the order is what we owe, in USD');
    assert.equal(d.summary.openingBalanceLocked, true, 'once it has a movement the opening balance is locked');
    assert.equal(d.recentActivity.length, 1);
    assert.equal(d.recentActivity[0].entryType, 'CONTAINER_ORDER');
    assert.equal(d.recentActivity[0].referenceNumber, c.body.data.ref);
    assert.equal(d.recentActivity[0].amount, 120);
    assert.deepEqual(d.recentActivity[0].runningBalance, { usd: 120, kz: 0 });
  });

  it('shows the last payment and the newest line first', async () => {
    const s = (await newSupplier('Paying Supplier', { type: 'EXTERNAL' })).body.data;
    await api(admin).post('/api/containers').send({ supplierId: s.id, items: [{ productId: product.id, quantity: 4, unitCost: 25 }] });
    const box = await Cashbox.create({ name: 'Detail USD box', currency: 'USD', balance: 500 });
    const p = await api(admin).post('/api/supplier-payments').send({ supplierId: s.id, cashboxId: String(box._id), amount: 40 });
    assert.equal(p.status, 201, JSON.stringify(p.body));
    const d = await detail(s.id);
    assert.equal(d.summary.lastPayment.number, p.body.data.number);
    assert.equal(d.summary.lastPayment.amount, 40);
    assert.equal(d.summary.lastPayment.currency, 'USD');
    assert.equal(d.summary.owed.usd, 60, '100 owed less the 40 paid');
    assert.equal(d.recentActivity[0].entryType, 'PAYMENT', 'newest first');
    assert.equal(d.recentActivity[0].amount, 40);
    assert.deepEqual(d.recentActivity[0].runningBalance, { usd: 60, kz: 0 });
    assert.equal(d.recentActivity[1].entryType, 'CONTAINER_ORDER');
    assert.deepEqual(d.recentActivity[1].runningBalance, { usd: 100, kz: 0 });
  });

  it('refuses an opening balance change once the supplier has transactions', async () => {
    const s = (await newSupplier('Locked Supplier', { type: 'EXTERNAL' })).body.data;
    await api(admin).post('/api/containers').send({ supplierId: s.id, items: [{ productId: product.id, quantity: 2, unitCost: 10 }] });
    const r = await api(admin).put(`/api/suppliers/${s.id}`).send({ openingBalance: { usd: 50, kz: 0 } });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.message, /locked/i);
    assert.equal((await detail(s.id)).summary.owed.usd, 20, 'the balance did not move');
  });

  it('still takes an opening balance while the supplier is untouched', async () => {
    const s = (await newSupplier('Untouched Supplier')).body.data;
    const r = await api(admin).put(`/api/suppliers/${s.id}`).send({ openingBalance: { usd: 40, kz: 0 } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.balanceUsd, 40);
    const d = await detail(s.id);
    assert.equal(d.summary.owed.usd, 40);
    assert.equal(d.recentActivity[0].entryType, 'OPENING_BALANCE');
  });
});
