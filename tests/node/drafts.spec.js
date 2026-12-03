const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');
const Invoice = require('../../src/modules/invoices/invoice');
const ReturnInvoice = require('../../src/modules/returns/returnInvoice');

let admin, mgr, sales, wh, cust, prod, boxUsd;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  sales = (await makeUser('SALES')).token;
  wh = (await makeUser('WAREHOUSE')).token;
  cust = await seed.customer(admin, { type: 'CREDIT' });
  prod = await seed.product(admin, { openingStock: 50, prices: { cash: 5, credit: 6, wholesale: 4 } });
  boxUsd = await Cashbox.create({ name: 'USD box', currency: 'USD', balance: 100 });
});
after(disconnect);

const stock = async () => (await seed.getProduct(admin, prod.id)).stock;
const bal = async () => (await seed.getCustomer(admin, cust.id)).balanceUsd;
const box = async () => (await Cashbox.findById(boxUsd._id)).balance;

describe('invoice drafts', () => {
  let draft;
  it('saving a draft changes nothing: no number, no stock, no balance, no invoice', async () => {
    const before = await Invoice.countDocuments();
    const s0 = await stock();
    const r = await api(sales).post('/api/invoices/drafts').send({ customerId: cust.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 4 }], notes: 'for Monday' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    draft = r.body.data;
    assert.equal(draft.status, 'DRAFT');
    assert.equal(draft.number, undefined);
    assert.equal(await Invoice.countDocuments(), before);
    assert.equal(await stock(), s0);
    assert.equal(await bal(), 0);
    const inList = await api(sales).get('/api/invoices');
    assert.equal(inList.body.data.length, before);
  });
  it('validates, and a custom price follows the role rule', async () => {
    assert.equal((await api(sales).post('/api/invoices/drafts').send({ items: [] })).status, 400);
    assert.equal((await api(sales).post('/api/invoices/drafts').send({ items: [{ productId: 'x', quantity: 1 }] })).status, 400);
    assert.equal((await api(sales).post('/api/invoices/drafts').send({ type: 'CREDIT', items: [{ productId: prod.id, quantity: 1 }] })).status, 400);
    assert.equal((await api(sales).post('/api/invoices/drafts').send({ customerId: cust.id, items: [{ productId: prod.id, quantity: 1, unitPrice: 1 }] })).status, 403);
    assert.equal((await api(mgr).post('/api/invoices/drafts').send({ customerId: cust.id, items: [{ productId: prod.id, quantity: 1, unitPrice: 1 }] })).status, 201);
    assert.equal((await api(wh).post('/api/invoices/drafts').send({ items: [{ productId: prod.id, quantity: 1 }] })).status, 403);
    assert.equal((await api().get('/api/invoices/drafts')).status, 401);
  });
  it('lists, reads and edits an open draft', async () => {
    assert.ok((await api(sales).get('/api/invoices/drafts')).body.data.some((d) => d.id === draft.id));
    assert.equal((await api(sales).get(`/api/invoices/drafts/${draft.id}`)).body.data.items[0].quantity, 4);
    const u = await api(sales).put(`/api/invoices/drafts/${draft.id}`).send({ customerId: cust.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 5 }], dueDate: '2099-01-01' });
    assert.equal(u.status, 200);
    assert.equal(u.body.data.items[0].quantity, 5);
    assert.equal(u.body.data.dueDate, '2099-01-01');
    assert.equal((await api(sales).get('/api/invoices/drafts/zzz')).status, 400);
    assert.equal((await api(sales).get('/api/invoices/drafts/64b000000000000000000000')).status, 404);
  });
  it('posting creates the real invoice once, with its number, stock and balance', async () => {
    const r = await api(sales).post(`/api/invoices/drafts/${draft.id}/post`).send({});
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.match(r.body.data.number, /\S/);
    assert.deepEqual(r.body.data.total, { usd: 30, kz: 0 });
    assert.equal(r.body.data.dueDate, '2099-01-01');
    assert.equal(await stock(), 45);
    assert.equal(await bal(), 30);
    assert.equal((await api(sales).post(`/api/invoices/drafts/${draft.id}/post`).send({})).status, 409);
    assert.equal((await api(sales).put(`/api/invoices/drafts/${draft.id}`).send({ items: [{ productId: prod.id, quantity: 1 }] })).status, 409);
    const d = (await api(sales).get(`/api/invoices/drafts/${draft.id}`)).body.data;
    assert.equal(d.status, 'POSTED');
    assert.equal(d.documentId, r.body.data.id);
  });
  it('a failing post leaves the draft open; a draft can be discarded', async () => {
    const big = (await api(sales).post('/api/invoices/drafts').send({ customerId: cust.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 9999 }] })).body.data;
    const bad = await api(sales).post(`/api/invoices/drafts/${big.id}/post`).send({});
    assert.ok(bad.status >= 400 && bad.status < 500);
    assert.equal((await api(sales).get(`/api/invoices/drafts/${big.id}`)).body.data.status, 'DRAFT');
    assert.equal((await api(sales).post(`/api/invoices/drafts/${big.id}/discard`)).body.data.status, 'DISCARDED');
    assert.equal((await api(sales).post(`/api/invoices/drafts/${big.id}/discard`)).status, 409);
    assert.equal(await stock(), 45);
  });
});

describe('invoice due date', () => {
  it('stores dueDate, shows overdue days while money is open, validates', async () => {
    const past = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
    const inv = await api(sales).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', date: `${past}`, dueDate: `${past}`, items: [{ productId: prod.id, quantity: 1 }] });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    assert.equal(inv.body.data.dueDate, past);
    assert.equal(inv.body.data.overdue, true);
    assert.ok(inv.body.data.overdueDays >= 9);
    const od = await api(sales).get('/api/invoices?overdue=true');
    assert.ok(od.body.data.some((d) => d.id === inv.body.data.id));
    assert.ok(!od.body.data.some((d) => d.dueDate === '2099-01-01'));
    assert.equal((await api(sales).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', dueDate: 'nope', items: [{ productId: prod.id, quantity: 1 }] })).status, 400);
    assert.equal((await api(sales).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', date: '2026-05-10', dueDate: '2026-05-01', items: [{ productId: prod.id, quantity: 1 }] })).status, 400);
    const cash = await api(sales).post('/api/invoices').send({ items: [{ productId: prod.id, quantity: 1 }], payments: [{ cashboxId: String(boxUsd._id), amount: 5 }] });
    assert.equal(cash.body.data.dueDate, null);
    assert.equal(cash.body.data.overdue, false);
  });
});

describe('return drafts and cancelling a return', () => {
  let inv, rd, posted;
  it('a return draft has no effect until posted', async () => {
    inv = (await api(sales).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', items: [{ productId: prod.id, quantity: 5 }] })).body.data;
    const s0 = await stock(); const b0 = await bal();
    const c0 = await ReturnInvoice.countDocuments();
    const r = await api(sales).post('/api/returns/drafts').send({ invoiceId: inv.id, items: [{ productId: prod.id, quantity: 2 }], reason: 'box damaged' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    rd = r.body.data;
    assert.equal(await ReturnInvoice.countDocuments(), c0);
    assert.equal(await stock(), s0);
    assert.equal(await bal(), b0);
    assert.equal((await api(sales).post('/api/returns/drafts').send({ invoiceId: inv.id, items: [{ productId: prod.id, quantity: 1, unitPrice: 2 }] })).status, 400);
    assert.equal((await api(sales).post('/api/returns/drafts').send({ items: [] })).status, 400);
    assert.equal((await api(wh).post('/api/returns/drafts').send({ items: [{ productId: prod.id, quantity: 1 }] })).status, 403);
  });
  it('posting runs the normal return rules', async () => {
    const s0 = await stock(); const b0 = await bal();
    const r = await api(sales).post(`/api/returns/drafts/${rd.id}/post`).send({});
    assert.equal(r.status, 201, JSON.stringify(r.body));
    posted = r.body.data;
    assert.deepEqual(posted.total, { usd: 12, kz: 0 });
    assert.equal(await stock(), s0 + 2);
    assert.equal(await bal(), b0 - 12);
    assert.equal((await api(sales).post(`/api/returns/drafts/${rd.id}/post`).send({})).status, 409);
    const tooMuch = (await api(sales).post('/api/returns/drafts').send({ invoiceId: inv.id, items: [{ productId: prod.id, quantity: 4 }] })).body.data;
    const bad = await api(sales).post(`/api/returns/drafts/${tooMuch.id}/post`).send({});
    assert.equal(bad.status, 400);
    assert.equal((await api(sales).get(`/api/returns/drafts/${tooMuch.id}`)).body.data.status, 'DRAFT');
  });
  it('cancelling a return puts everything back: stock, customer debt, returnable quantity', async () => {
    assert.equal((await api(sales).post(`/api/returns/${posted.id}/cancel`).send({})).status, 403);
    const s0 = await stock(); const b0 = await bal();
    const r = await api(mgr).post(`/api/returns/${posted.id}/cancel`).send({ reason: 'entered by mistake' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'CANCELLED');
    assert.equal(await stock(), s0 - 2);
    assert.equal(await bal(), b0 + 12);
    const d = (await api(admin).get(`/api/invoices/${inv.id}`)).body.data;
    assert.equal(d.items[0].returnableQty, 5);
    assert.deepEqual(d.returned, { usd: 0, kz: 0 });
    assert.equal((await api(mgr).post(`/api/returns/${posted.id}/cancel`).send({})).status, 400);
    assert.equal((await api(admin).get('/api/returns?status=cancelled')).body.data.length >= 1, true);
    assert.equal((await api(admin).get('/api/returns?status=posted')).body.data.some((x) => x.id === posted.id), false);
    const log = await require('../../src/shared/models/auditLog').findOne({ entityId: posted.id, action: 'CANCEL' });
    assert.ok(log);
  });
  it('a cash refund goes back into the cashbox when the return is cancelled', async () => {
    const i2 = (await api(sales).post('/api/invoices').send({ items: [{ productId: prod.id, quantity: 2 }], payments: [{ cashboxId: String(boxUsd._id), amount: 10 }] })).body.data;
    const b0 = await box();
    const r = await api(sales).post('/api/returns').send({ invoiceId: i2.id, items: [{ productId: prod.id, quantity: 2 }], refunds: [{ cashboxId: String(boxUsd._id), amount: 10 }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(await box(), b0 - 10);
    assert.equal((await api(mgr).post(`/api/returns/${r.body.data.id}/cancel`).send({})).status, 200);
    assert.equal(await box(), b0);
  });
  it('an invoice with only a cancelled return can be cancelled', async () => {
    const i3 = (await api(sales).post('/api/invoices').send({ items: [{ productId: prod.id, quantity: 1 }], payments: [{ cashboxId: String(boxUsd._id), amount: 5 }] })).body.data;
    const r = (await api(sales).post('/api/returns').send({ invoiceId: i3.id, items: [{ productId: prod.id, quantity: 1 }], refunds: [{ cashboxId: String(boxUsd._id), amount: 5 }] })).body.data;
    assert.equal((await api(mgr).post(`/api/invoices/${i3.id}/cancel`).send({})).status, 400);
    await api(mgr).post(`/api/returns/${r.id}/cancel`).send({});
    assert.equal((await api(mgr).post(`/api/invoices/${i3.id}/cancel`).send({})).status, 200);
  });
});

describe('a return draft is numbered from the moment it is saved', () => {
  it('the list shows it as a draft with its number, and posting keeps that number', async () => {
    const c = await seed.customer(admin, { type: 'CREDIT' });
    const p = await seed.product(admin, { openingStock: 5, prices: { cash: 5, credit: 6, wholesale: 4 } });
    const inv = (await api(sales).post('/api/invoices').send({
      customerId: c.id, type: 'CREDIT', items: [{ productId: p.id, quantity: 2 }] })).body.data;
    const d = (await api(sales).post('/api/returns/drafts').send({
      invoiceId: inv.id, items: [{ productId: p.id, quantity: 1 }] })).body.data;
    assert.match(String(d.number), /^RET-\d{6}$/);

    const list = (await api(admin).get('/api/returns')).body.data;
    const row = list.find((x) => x.id === d.id);
    assert.ok(row, 'the draft is in the returns list');
    assert.equal(row.status, 'DRAFT');
    assert.equal(row.number, d.number);
    assert.deepEqual(row.total, { usd: 0, kz: 0 });
    assert.equal(row.itemsCount, 1);
    assert.equal((await api(admin).get('/api/returns?status=draft')).body.data.some((x) => x.id === d.id), true);
    assert.equal((await api(admin).get('/api/returns?status=posted')).body.data.some((x) => x.id === d.id), false);

    const posted = await api(sales).post(`/api/returns/drafts/${d.id}/post`).send({});
    assert.equal(posted.status, 201, JSON.stringify(posted.body));
    assert.equal(posted.body.data.number, d.number, 'posting keeps the draft number');
    assert.equal((await api(admin).get('/api/returns?status=draft')).body.data.some((x) => x.id === d.id), false);
    const after = (await api(admin).get('/api/returns?status=posted')).body.data.find((x) => x.id === posted.body.data.id);
    assert.equal(after.number, d.number);
  });
});
