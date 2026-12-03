const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');

let admin, mgr, sales, wh, cust, prod, kzProd, boxUsd, boxKz, credInv;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  sales = (await makeUser('SALES')).token;
  wh = (await makeUser('WAREHOUSE')).token;
  cust = await seed.customer(admin, { type: 'CREDIT' });
  prod = await seed.product(admin, { openingStock: 50, prices: { cash: 5, credit: 6, wholesale: 4 } });
  kzProd = await seed.product(admin, { currency: 'Kz', cost: 100, openingStock: 20, prices: { cash: 900, credit: 1000, wholesale: 800 } });
  boxUsd = await Cashbox.create({ name: 'USD box', currency: 'USD', balance: 100 });
  boxKz = await Cashbox.create({ name: 'Kz box', currency: 'Kz', balance: 100000 });
});
after(disconnect);

const stock = async () => (await seed.getProduct(admin, prod.id)).stock;
const bal = async () => (await seed.getCustomer(admin, cust.id)).balanceUsd;
const usdBox = async () => (await Cashbox.findById(boxUsd._id)).balance;
const ret = (token, body) => api(token).post('/api/returns').send(body);

describe('returns: from an invoice', () => {
  it('requires login; warehouse cannot create; validates body', async () => {
    assert.equal((await api().get('/api/returns')).status, 401);
    assert.equal((await ret(wh, { items: [{ productId: prod.id, quantity: 1 }] })).status, 403);
    assert.equal((await ret(sales, { invoiceId: 'x', items: [{ productId: prod.id, quantity: 1 }] })).status, 400);
    assert.equal((await ret(sales, { items: [] })).status, 400);
    assert.equal((await ret(sales, { items: [{ productId: prod.id, quantity: 0 }] })).status, 400);
    assert.equal((await ret(sales, { invoiceId: '64b000000000000000000000', items: [{ productId: prod.id, quantity: 1 }] })).status, 404);
  });

  it('partial return: invoice price, customer credited, stock back, link saved', async () => {
    const inv = await api(sales).post('/api/invoices').send({
      customerId: cust.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 5 }] });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    credInv = inv.body.data;
    assert.equal(await bal(), 30);
    assert.equal(await stock(), 45);

    const r = await ret(sales, { invoiceId: credInv.id, items: [{ productId: prod.id, quantity: 2 }], reason: 'damaged box' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.invoiceId, credInv.id);
    assert.equal(r.body.data.invoiceNumber, credInv.number);
    assert.equal(r.body.data.customerId, cust.id);
    assert.deepEqual(r.body.data.total, { usd: 12, kz: 0 });
    assert.deepEqual(r.body.data.credited, { usd: 12, kz: 0 });
    assert.equal(r.body.data.items[0].unitPrice, 6);
    assert.equal(await bal(), 18);
    assert.equal(await stock(), 47);
  });

  it('invoice detail shows what is still returnable', async () => {
    const d = (await api(admin).get(`/api/invoices/${credInv.id}`)).body.data;
    assert.equal(d.items[0].returnedQty, 2);
    assert.equal(d.items[0].returnableQty, 3);
    // net of returns: 30 sold, 12 came back, nothing was paid, so 18 is still open
    assert.deepEqual(d.total, { usd: 18, kz: 0 });
    assert.deepEqual(d.open, { usd: 18, kz: 0 });
    assert.deepEqual(d.collected, { usd: 0, kz: 0 });
    assert.deepEqual(d.grossTotal, { usd: 30, kz: 0 });
    assert.deepEqual(d.returned, { usd: 12, kz: 0 });
    assert.equal(d.status, 'Unpaid');
  });

  it('cannot return more than is left, cannot set a price, product must be on the invoice', async () => {
    assert.equal((await ret(sales, { invoiceId: credInv.id, items: [{ productId: prod.id, quantity: 4 }] })).status, 400);
    assert.equal((await ret(sales, { invoiceId: credInv.id, items: [{ productId: prod.id, quantity: 2 }, { productId: prod.id, quantity: 2 }] })).status, 400);
    assert.equal((await ret(mgr, { invoiceId: credInv.id, items: [{ productId: prod.id, quantity: 1, unitPrice: 1 }] })).status, 400);
    assert.equal((await ret(sales, { invoiceId: credInv.id, items: [{ productId: kzProd.id, quantity: 1 }] })).status, 400);
    assert.equal(await stock(), 47);
  });

  it('an invoice with returns cannot be cancelled', async () => {
    assert.equal((await api(admin).post(`/api/invoices/${credInv.id}/cancel`).send({})).status, 400);
  });

  it('return the rest, then nothing is left', async () => {
    const r = await ret(sales, { invoiceId: credInv.id, items: [{ productId: prod.id, quantity: 3 }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(await bal(), 0);
    assert.equal(await stock(), 50);
    assert.equal((await ret(sales, { invoiceId: credInv.id, items: [{ productId: prod.id, quantity: 1 }] })).status, 400);
    const d = (await api(admin).get(`/api/invoices/${credInv.id}`)).body.data;
    assert.deepEqual(d.total, { usd: 0, kz: 0 });
    assert.deepEqual(d.open, { usd: 0, kz: 0 });
    assert.equal(d.status, 'Returned');
    assert.equal((await api(admin).get('/api/invoices?status=returned')).body.total, 1);
    assert.equal((await api(admin).get(`/api/invoices?customerId=${cust.id}&status=unpaid`)).body.total, 0);
  });

  it('list, filters, detail, bad ids', async () => {
    const all = await api(admin).get('/api/returns');
    assert.equal(all.body.total, 2);
    assert.equal((await api(admin).get(`/api/returns?invoiceId=${credInv.id}`)).body.total, 2);
    assert.equal((await api(admin).get(`/api/returns?search=${credInv.number}`)).body.total, 2);
    const id = all.body.data[0].id;
    assert.equal((await api(admin).get(`/api/returns/${id}`)).body.data.items.length, 1);
    assert.equal((await api(admin).get('/api/returns/64b000000000000000000000')).status, 404);
    assert.equal((await api(admin).get('/api/returns/bad')).status, 400);
  });
});

describe('returns: walk-in invoice and refunds', () => {
  let walk;
  it('a walk-in return must be refunded in full', async () => {
    const inv = await api(sales).post('/api/invoices').send({
      items: [{ productId: prod.id, quantity: 2 }], payments: [{ cashboxId: String(boxUsd._id), amount: 10 }] });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    walk = inv.body.data;
    assert.equal(await usdBox(), 110);
    assert.equal((await ret(sales, { invoiceId: walk.id, items: [{ productId: prod.id, quantity: 1 }] })).status, 400);
    assert.equal(await stock(), 48);
    const r = await ret(sales, { invoiceId: walk.id, items: [{ productId: prod.id, quantity: 1 }],
      refunds: [{ cashboxId: String(boxUsd._id), amount: 5 }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.data.refunded, { usd: 5, kz: 0 });
    assert.equal(await usdBox(), 105);
    assert.equal(await stock(), 49);
    // net of returns: 10 sold, 5 refunded, so 5 collected and nothing open
    const d = (await api(admin).get(`/api/invoices/${walk.id}`)).body.data;
    assert.deepEqual(d.total, { usd: 5, kz: 0 });
    assert.deepEqual(d.collected, { usd: 5, kz: 0 });
    assert.deepEqual(d.open, { usd: 0, kz: 0 });
    assert.equal(d.status, 'Paid');
  });

  it('no currency conversion on refunds', async () => {
    const base = { invoiceId: walk.id, items: [{ productId: prod.id, quantity: 1 }] };
    assert.equal((await ret(sales, { ...base, refunds: [{ cashboxId: String(boxKz._id), amount: 5, currency: 'USD' }] })).status, 400);
    assert.equal((await ret(sales, { ...base, refunds: [{ cashboxId: String(boxUsd._id), amount: 5, exchangeRate: 900 }] })).status, 400);
    assert.equal((await ret(sales, { ...base, refunds: [{ cashboxId: String(boxKz._id), amount: 4500 }] })).status, 400);
    assert.equal(await stock(), 49);
    assert.equal(await usdBox(), 105);
  });
});

describe('no manual exchange rate on invoices', () => {
  it('a payment must be in the cashbox currency and the invoice currency', async () => {
    const before = await usdBox();
    const r = await api(admin).post('/api/invoices').send({
      items: [{ productId: kzProd.id, quantity: 1 }],
      payments: [{ cashboxId: String(boxUsd._id), amount: 1, targetCurrency: 'Kz', exchangeRate: 900 }] });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(await usdBox(), before);
  });
  it('a Kz sale paid from a Kz cashbox still works', async () => {
    const r = await api(admin).post('/api/invoices').send({
      items: [{ productId: kzProd.id, quantity: 1 }],
      payments: [{ cashboxId: String(boxKz._id), amount: 900 }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.data.total, { usd: 0, kz: 900 });
    assert.equal(r.body.data.status, 'Paid');
  });
});

describe('a damaged item comes back without credit', () => {
  it('the damaged line pays the customer nothing and the goods land in the damaged bucket', async () => {
    const c = await seed.customer(admin, { type: 'CREDIT' });
    const p = await seed.product(admin, { openingStock: 10, prices: { cash: 5, credit: 6, wholesale: 4 } });
    const inv = await api(sales).post('/api/invoices').send({
      customerId: c.id, type: 'CREDIT', items: [{ productId: p.id, quantity: 3 }] });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    assert.equal((await seed.getCustomer(admin, c.id)).balanceUsd, 18);
    assert.equal((await seed.getProduct(admin, p.id)).stock, 7);

    const r = await ret(sales, {
      invoiceId: inv.body.data.id,
      items: [
        { productId: p.id, quantity: 1, stockBucket: 'DAMAGED' },
        { productId: p.id, quantity: 1, stockBucket: 'AVAILABLE' },
      ],
      reason: 'one damaged' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    // Only the sellable line is money: one unit at the invoice price of 6.
    assert.deepEqual(r.body.data.total, { usd: 6, kz: 0 });
    assert.deepEqual(r.body.data.credited, { usd: 6, kz: 0 });
    assert.deepEqual(r.body.data.refunded, { usd: 0, kz: 0 });
    const damagedLine = r.body.data.items.find((i) => i.stockBucket === 'DAMAGED');
    const goodLine = r.body.data.items.find((i) => i.stockBucket === 'AVAILABLE');
    // The damaged line reads unit price 0.00 and line 0.00, as the design shows.
    assert.equal(damagedLine.unitPrice, 0);
    assert.equal(damagedLine.lineTotal, 0);
    assert.equal(goodLine.unitPrice, 6);
    assert.equal(goodLine.lineTotal, 6);

    // The customer is credited the sellable unit only.
    assert.equal((await seed.getCustomer(admin, c.id)).balanceUsd, 12);
    const after = await seed.getProduct(admin, p.id);
    assert.equal(after.stock, 8, 'the sellable unit is back on the shelf');
    assert.equal(after.damaged, 1, 'the damaged unit is in the damaged bucket');
    // Both units count as returned, so neither can be returned again.
    const d = (await api(admin).get(`/api/invoices/${inv.body.data.id}`)).body.data;
    assert.equal(d.items[0].returnedQty, 2);
    assert.equal(d.items[0].returnableQty, 1);
  });
});
