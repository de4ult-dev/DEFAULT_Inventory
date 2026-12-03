const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');
const ShareLink = require('../../src/modules/shares/shareLink');
const User = require('../../src/modules/users/user');

let admin, sales, sales2, salesUser, viewer, inv, pay;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  ({ token: sales, user: salesUser } = await makeUser('SALES'));
  sales2 = (await makeUser('SALES')).token;
  viewer = (await makeUser('VIEWER')).token;
  const p = await seed.product(admin, { name: 'Monitor', openingStock: 50, prices: { cash: 100, credit: 120, wholesale: 90 } });
  const c = await seed.customer(admin, { name: 'أحمد عصام', type: 'CREDIT' });
  inv = (await api(sales).post('/api/invoices').send({ customerId: c.id, type: 'CREDIT', items: [{ productId: p.id, quantity: 1 }] })).body.data;
  const loc = await seed.supplier(admin, { type: 'LOCAL' });
  const box = await Cashbox.create({ name: 'Kz', currency: 'Kz', balance: 5000 });
  pay = (await api(admin).post('/api/supplier-payments').send({ supplierId: loc.id, cashboxId: String(box._id), amount: 10, confirmOverpay: true })).body.data;
});
after(disconnect);

const bin = (res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); };
const open = (url) => api().get(url).buffer(true).parse(bin);
const path = (data) => new URL(data.url).pathname;

describe('share links', () => {
  let link;
  it('needs a login, a known type and a document the person may read', async () => {
    assert.equal((await api().post('/api/shares').send({ type: 'INVOICE', id: inv.id })).status, 401);
    assert.equal((await api(sales).post('/api/shares').send({ type: 'NOPE', id: inv.id })).status, 400);
    assert.equal((await api(sales).post('/api/shares').send({ type: 'INVOICE', id: 'x' })).status, 400);
    assert.equal((await api(sales).post('/api/shares').send({ type: 'INVOICE', id: '64b000000000000000000000' })).status, 404);
    assert.equal((await api(sales).post('/api/shares').send({ type: 'SUPPLIER_PAYMENT', id: pay.id })).status, 403, 'a salesperson cannot read supplier payments, so cannot share them');
    assert.equal((await api(viewer).post('/api/shares').send({ type: 'SUPPLIER_PAYMENT', id: pay.id })).status, 201);
  });
  it('creates a link that lasts 7 days; the secret is not stored', async () => {
    const r = await api(sales).post('/api/shares').send({ type: 'INVOICE', id: inv.id, lang: 'ar' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    link = r.body.data;
    assert.match(link.url, /\/api\/shares\/public\/[\w-]{40,}$/);
    assert.match(link.whatsappUrl, /^https:\/\/wa\.me\/\?text=/);
    assert.equal(link.docNumber, inv.number);
    const days = (new Date(link.expiresAt) - Date.now()) / 86400000;
    assert.ok(days > 6.99 && days <= 7, String(days));
    const row = await ShareLink.findById(link.id).lean();
    assert.ok(!JSON.stringify(row).includes(path(link).split('/').pop()), 'the token itself is not in the database');
  });
  it('anyone with the link gets the PDF, no login, in the chosen language, not cached', async () => {
    const r = await open(path(link));
    assert.equal(r.status, 200);
    assert.equal(r.body.slice(0, 5).toString(), '%PDF-');
    assert.equal(r.headers['content-language'], 'ar');
    assert.match(r.headers['content-disposition'], /^inline/);
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.equal((await ShareLink.findById(link.id)).openCount, 1);
  });
  it('a wrong secret gives 404 and nothing else is guessable', async () => {
    assert.equal((await open('/api/shares/public/' + 'a'.repeat(43))).status, 404);
    assert.equal((await open('/api/shares/public/short')).status, 404);
  });
  it('the list never shows the secret; only the maker or a manager sees and revokes it', async () => {
    const mine = await api(sales).get(`/api/shares?type=INVOICE&id=${inv.id}`);
    assert.equal(mine.body.total, 1);
    assert.ok(!JSON.stringify(mine.body).includes('url'));
    assert.equal((await api(sales2).get(`/api/shares?type=INVOICE&id=${inv.id}`)).body.total, 0);
    assert.equal((await api(sales2).post(`/api/shares/${link.id}/revoke`)).status, 403);
  });
  it('revoking stops the link right away (410), and a manager may revoke', async () => {
    const r2 = await api(sales).post('/api/shares').send({ type: 'INVOICE', id: inv.id });
    const l2 = r2.body.data;
    assert.equal((await api(admin).post(`/api/shares/${l2.id}/revoke`)).status, 200);
    assert.equal((await open(path(l2))).status, 410);
    assert.equal((await api(sales).post(`/api/shares/${link.id}/revoke`)).status, 200);
    assert.equal((await open(path(link))).status, 410);
    assert.equal((await api(sales).get(`/api/shares?id=${inv.id}`)).body.data.every((x) => x.active === false), true);
  });
  it('an expired link answers 410', async () => {
    const r = await api(sales).post('/api/shares').send({ type: 'INVOICE', id: inv.id });
    await ShareLink.updateOne({ _id: r.body.data.id }, { expiresAt: new Date(Date.now() - 1000) });
    assert.equal((await open(path(r.body.data))).status, 410);
  });
  it('the link stops when the person who made it is switched off', async () => {
    const r = await api(sales).post('/api/shares').send({ type: 'INVOICE', id: inv.id });
    assert.equal((await open(path(r.body.data))).status, 200);
    await User.updateOne({ _id: salesUser._id }, { isActive: false });
    assert.equal((await open(path(r.body.data))).status, 410);
    await User.updateOne({ _id: salesUser._id }, { isActive: true });
  });
});
