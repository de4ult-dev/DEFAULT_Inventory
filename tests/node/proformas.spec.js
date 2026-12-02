const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');

let admin, mgr, sales, wh, cust, prod, boxUsd;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  sales = (await makeUser('SALES')).token;
  wh = (await makeUser('WAREHOUSE')).token;
  cust = await seed.customer(admin, { type: 'CREDIT' });
  prod = await seed.product(admin, { openingStock: 50, prices: { cash: 5, credit: 6, wholesale: 4 } });
  boxUsd = await Cashbox.create({ name: 'USD box', currency: 'USD', balance: 0 });
});
after(disconnect);

const stock = async () => (await seed.getProduct(admin, prod.id)).stock;
const bal = async () => (await seed.getCustomer(admin, cust.id)).balanceUsd;
const box = async () => (await Cashbox.findById(boxUsd._id)).balance;
const line = (over = {}) => ({ productId: prod.id, quantity: 2, ...over });
const post = (token, url, body = {}) => api(token).post(url).send(body);

let walk, credit, custom;
describe('proformas: create, edit, read', () => {
  it('requires login; warehouse cannot create; validates body', async () => {
    assert.equal((await api().get('/api/proformas')).status, 401);
    assert.equal((await post(wh, '/api/proformas', { items: [line()] })).status, 403);
    assert.equal((await post(sales, '/api/proformas', { items: [] })).status, 400);
    assert.equal((await post(sales, '/api/proformas', { items: [line({ quantity: 0 })] })).status, 400);
    assert.equal((await post(sales, '/api/proformas', { customerId: 'x', items: [line()] })).status, 400);
    assert.equal((await post(sales, '/api/proformas', { items: [line()], validUntil: 'nope' })).status, 400);
  });

  it('walk-in quote: priced from the list, no stock or balance effect', async () => {
    const r = await post(sales, '/api/proformas', { items: [line()] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    walk = r.body.data;
    assert.match(walk.number, /^PRO-/);
    assert.equal(walk.status, 'Draft');
    assert.equal(walk.walkIn, true);
    assert.deepEqual(walk.total, { usd: 10, kz: 0 });
    assert.equal(await stock(), 50);
  });

  it('customer quote uses the customer price list', async () => {
    const r = await post(sales, '/api/proformas', { customerId: cust.id, items: [line({ quantity: 3 })] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    credit = r.body.data;
    assert.equal(credit.priceList, 'CREDIT');
    assert.deepEqual(credit.total, { usd: 18, kz: 0 });
    assert.equal(await bal(), 0);
  });

  it('a custom price is role-only', async () => {
    assert.equal((await post(sales, '/api/proformas', { items: [line({ unitPrice: 1 })] })).status, 403);
    const r = await post(mgr, '/api/proformas', { items: [line({ quantity: 4, unitPrice: 1 })] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    custom = r.body.data;
    assert.deepEqual(custom.total, { usd: 4, kz: 0 });
  });

  it('edit a draft: items are priced again, custom price still role-only', async () => {
    const r = await api(sales).put(`/api/proformas/${credit.id}`).send({ items: [line({ quantity: 5 })], notes: 'bigger' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.data.total, { usd: 30, kz: 0 });
    assert.equal(r.body.data.notes, 'bigger');
    assert.equal((await api(sales).put(`/api/proformas/${credit.id}`).send({ items: [line({ unitPrice: 1 })] })).status, 403);
    assert.equal((await api(sales).put('/api/proformas/64b000000000000000000000').send({})).status, 404);
    assert.equal((await api(sales).put('/api/proformas/bad').send({})).status, 400);
  });

  it('list, filters, detail, bad ids', async () => {
    assert.equal((await api(admin).get('/api/proformas')).body.total, 3);
    assert.equal((await api(admin).get('/api/proformas?status=draft')).body.total, 3);
    assert.equal((await api(admin).get('/api/proformas?status=converted')).body.total, 0);
    assert.equal((await api(admin).get(`/api/proformas?customerId=${cust.id}`)).body.total, 1);
    assert.equal((await api(admin).get(`/api/proformas?search=${walk.number}`)).body.total, 1);
    assert.equal((await api(admin).get(`/api/proformas/${walk.id}`)).body.data.items.length, 1);
    assert.equal((await api(admin).get('/api/proformas/64b000000000000000000000')).status, 404);
    assert.equal((await api(admin).get('/api/proformas/bad')).status, 400);
  });
});

describe('proformas: convert to invoice', () => {
  it('customer proforma becomes a credit invoice at the quoted prices', async () => {
    const r = await post(sales, `/api/proformas/${credit.id}/convert`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.proforma.status, 'Converted');
    assert.equal(r.body.data.proforma.invoiceNumber, r.body.data.invoiceNumber);
    assert.equal(await stock(), 45);
    assert.equal(await bal(), 30);
    const inv = (await api(admin).get(`/api/invoices/${r.body.data.invoiceId}`)).body.data;
    assert.deepEqual(inv.total, { usd: 30, kz: 0 });
    assert.equal(inv.customerId, cust.id);
  });

  it('a converted proforma cannot be converted, edited or cancelled again', async () => {
    assert.equal((await post(sales, `/api/proformas/${credit.id}/convert`)).status, 400);
    assert.equal((await api(sales).put(`/api/proformas/${credit.id}`).send({ notes: 'x' })).status, 400);
    assert.equal((await post(sales, `/api/proformas/${credit.id}/cancel`)).status, 400);
    assert.equal(await stock(), 45);
  });

  it('walk-in conversion needs full payment; a failed try leaves it a draft', async () => {
    const r = await post(sales, `/api/proformas/${walk.id}/convert`);
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal((await api(admin).get(`/api/proformas/${walk.id}`)).body.data.status, 'Draft');
    assert.equal(await stock(), 45);
    const ok = await post(sales, `/api/proformas/${walk.id}/convert`, { payments: [{ cashboxId: String(boxUsd._id), amount: 10 }] });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(await box(), 10);
    assert.equal(await stock(), 43);
  });

  it('a quoted custom price converts only for SUPER_ADMIN or MANAGER', async () => {
    const no = await post(sales, `/api/proformas/${custom.id}/convert`, { payments: [{ cashboxId: String(boxUsd._id), amount: 4 }] });
    assert.equal(no.status, 403, JSON.stringify(no.body));
    assert.equal((await api(admin).get(`/api/proformas/${custom.id}`)).body.data.status, 'Draft');
    const yes = await post(mgr, `/api/proformas/${custom.id}/convert`, { payments: [{ cashboxId: String(boxUsd._id), amount: 4 }] });
    assert.equal(yes.status, 200, JSON.stringify(yes.body));
    const inv = (await api(admin).get(`/api/invoices/${yes.body.data.invoiceId}`)).body.data;
    assert.deepEqual(inv.total, { usd: 4, kz: 0 });
    assert.equal(await box(), 14);
  });

  it('unknown and bad ids', async () => {
    assert.equal((await post(admin, '/api/proformas/64b000000000000000000000/convert')).status, 404);
    assert.equal((await post(admin, '/api/proformas/bad/convert')).status, 400);
  });
});

describe('proformas: cancel and expiry', () => {
  it('cancel a draft', async () => {
    const p = (await post(sales, '/api/proformas', { items: [line()] })).body.data;
    const r = await post(sales, `/api/proformas/${p.id}/cancel`, { reason: 'customer left' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'Cancelled');
    assert.equal(r.body.data.cancelReason, 'customer left');
    assert.equal((await post(sales, `/api/proformas/${p.id}/convert`)).status, 400);
    assert.equal((await api(admin).get('/api/proformas?status=cancelled')).body.total, 1);
  });

  it('an expired draft cannot be converted until its date is moved', async () => {
    const p = (await post(sales, '/api/proformas', { items: [line()], validUntil: '2020-01-01' })).body.data;
    assert.equal(p.status, 'Expired');
    const s0 = await stock();
    assert.equal((await post(sales, `/api/proformas/${p.id}/convert`, { payments: [{ cashboxId: String(boxUsd._id), amount: 10 }] })).status, 400);
    assert.equal(await stock(), s0);
    const e = await api(sales).put(`/api/proformas/${p.id}`).send({ validUntil: '2999-01-01' });
    assert.equal(e.body.data.status, 'Draft');
    const ok = await post(sales, `/api/proformas/${p.id}/convert`, { payments: [{ cashboxId: String(boxUsd._id), amount: 10 }] });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
  });
});
