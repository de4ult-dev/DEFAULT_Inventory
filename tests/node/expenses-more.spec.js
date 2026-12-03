const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-up-'));
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const Cashbox = require('../../src/modules/treasury/cashbox');
const CashMove = require('../../src/modules/treasury/cashMove');

let admin, mgr, acc, sales, viewer, boxKz, boxUsd;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  acc = (await makeUser('ACCOUNTANT')).token;
  sales = (await makeUser('SALES')).token;
  viewer = (await makeUser('VIEWER')).token;
  boxKz = await Cashbox.create({ name: 'EM Kz', currency: 'Kz', balance: 10000 });
  boxUsd = await Cashbox.create({ name: 'EM USD', currency: 'USD', balance: 100 });
});
after(disconnect);

const box = async (b) => (await Cashbox.findById(b._id)).balance;
const mk = (t, over = {}) => api(t).post('/api/expenses').send({ category: 'RENT', amount: 1000, currency: 'Kz', cashboxId: String(boxKz._id), ...over });

describe('expense categories', () => {
  it('list with counts; only SUPER_ADMIN and MANAGER manage', async () => {
    const r = await api(viewer).get('/api/expenses/categories/manage');
    assert.equal(r.status, 200);
    assert.ok(r.body.data.find((c) => c.code === 'RENT' && c.isSystem));
    assert.equal((await api(acc).post('/api/expenses/categories').send({ name: 'Fuel' })).status, 403);
    assert.equal((await api(sales).get('/api/expenses/categories/manage')).status, 403);
  });
  it('create, edit, switch off and on', async () => {
    assert.equal((await api(mgr).post('/api/expenses/categories').send({ name: '' })).status, 400);
    assert.equal((await api(mgr).post('/api/expenses/categories').send({ name: 'x', defaultCurrency: 'EUR' })).status, 400);
    const c = await api(mgr).post('/api/expenses/categories').send({ name: 'Fuel', code: 'FUEL', defaultCurrency: 'kz' });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    assert.equal(c.body.data.defaultCurrency, 'Kz');
    assert.equal((await api(mgr).post('/api/expenses/categories').send({ name: 'Fuel2', code: 'FUEL' })).status, 400);
    assert.equal((await api(mgr).post('/api/expenses/categories').send({ name: 'fuel' })).status, 400);
    assert.equal((await api(mgr).put('/api/expenses/categories/FUEL').send({ name: 'Fuel and oil', defaultCurrency: 'USD' })).body.data.defaultCurrency, 'USD');
    assert.ok((await api(acc).get('/api/expenses/categories')).body.data.includes('FUEL'));
    assert.equal((await mk(admin, { category: 'FUEL' })).status, 201);
    assert.equal((await api(mgr).patch('/api/expenses/categories/FUEL/status').send({ isActive: 'no' })).status, 400);
    assert.equal((await api(mgr).patch('/api/expenses/categories/FUEL/status').send({ isActive: false })).body.data.isActive, false);
    assert.ok(!(await api(acc).get('/api/expenses/categories')).body.data.includes('FUEL'));
    assert.equal((await mk(admin, { category: 'FUEL' })).status, 400);
    const m = await api(mgr).get('/api/expenses/categories/manage');
    assert.equal(m.body.data.find((x) => x.code === 'FUEL').expenseCount, 1);
    assert.equal((await api(mgr).patch('/api/expenses/categories/OTHER/status').send({ isActive: false })).status, 400);
    assert.equal((await api(mgr).put('/api/expenses/categories/NOPE').send({ name: 'z' })).status, 404);
    assert.equal((await api(mgr).patch('/api/expenses/categories/FUEL/status').send({ isActive: true })).body.data.isActive, true);
  });
});

describe('lump sum with period', () => {
  it('stores the period and validates it', async () => {
    assert.equal((await mk(admin, { periodFrom: '2026-12-31', periodTo: '2026-12-01' })).status, 400);
    assert.equal((await mk(admin, { periodFrom: 'bad' })).status, 400);
    const r = await mk(admin, { periodFrom: '2026-12-01', periodTo: '2026-12-31', description: 'December rent' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.periodFrom, '2026-12-01');
    assert.equal(r.body.data.periodTo, '2026-12-31');
    assert.equal(r.body.data.isLumpSum, true);
  });
});

describe('edit expense', () => {
  let e;
  it('text fields: any writer; money untouched', async () => {
    e = (await mk(admin, { amount: 2000 })).body.data;
    const before = await box(boxKz);
    const r = await api(acc).put(`/api/expenses/${e.id}`).send({ description: 'new text', category: 'OFFICE' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.category, 'OFFICE');
    assert.equal(r.body.data.description, 'new text');
    assert.equal(await box(boxKz), before);
    assert.equal((await api(sales).put(`/api/expenses/${e.id}`).send({ description: 'x' })).status, 403);
    assert.equal((await api(acc).put(`/api/expenses/${e.id}`).send({})).status, 400);
    assert.equal((await api(acc).put(`/api/expenses/${e.id}`).send({ category: 'PIZZA' })).status, 400);
    assert.equal((await api(acc).put('/api/expenses/x').send({ description: 'a' })).status, 400);
  });
  it('amount, currency or cashbox need SUPER_ADMIN or MANAGER, by role only', async () => {
    assert.equal((await api(acc).put(`/api/expenses/${e.id}`).send({ amount: 5 })).status, 403);
    assert.equal((await api(acc).put(`/api/expenses/${e.id}`).send({ amount: 5, isApproved: true, userRole: 'MANAGER' })).status, 403);
  });
  it('a new amount moves the difference in the same cashbox', async () => {
    const before = await box(boxKz);
    const r = await api(mgr).put(`/api/expenses/${e.id}`).send({ amount: 1500 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.amount, 1500);
    assert.equal(await box(boxKz), before + 500);
    assert.equal((await api(mgr).put(`/api/expenses/${e.id}`).send({ amount: 999999999 })).status, 400);
    assert.equal(await box(boxKz), before + 500);
  });
  it('moving to another cashbox puts the money back and pays from the new one', async () => {
    const kzBefore = await box(boxKz);
    const usdBefore = await box(boxUsd);
    const r = await api(mgr).put(`/api/expenses/${e.id}`).send({ cashboxId: String(boxUsd._id), currency: 'USD', amount: 10 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.currency, 'USD');
    assert.equal(r.body.data.cashbox, 'EM USD');
    assert.equal(await box(boxKz), kzBefore + 1500 - 0);
    assert.equal(await box(boxUsd), usdBefore - 10);
    const mv = await CashMove.find({ referenceType: 'EXPENSE', referenceNumber: e.number });
    assert.ok(mv.length >= 4);
  });
  it('a cancelled expense cannot be edited', async () => {
    await api(mgr).post(`/api/expenses/${e.id}/cancel`).send({});
    assert.equal((await api(mgr).put(`/api/expenses/${e.id}`).send({ description: 'late' })).status, 400);
  });
});

describe('receipt attachment', () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
  let e;
  it('upload, download, replace, remove', async () => {
    e = (await mk(acc)).body.data;
    assert.equal((await api().post(`/api/expenses/${e.id}/receipt`).set('Content-Type', 'image/png').send(png)).status, 401);
    assert.equal((await api(sales).post(`/api/expenses/${e.id}/receipt`).set('Content-Type', 'image/png').send(png)).status, 403);
    assert.equal((await api(acc).post(`/api/expenses/${e.id}/receipt`).send({ a: 1 })).status, 400);
    assert.equal((await api(acc).post(`/api/expenses/${e.id}/receipt`).set('Content-Type', 'image/png').send(Buffer.from('not an image at all'))).status, 400);
    const up = await api(acc).post(`/api/expenses/${e.id}/receipt?filename=bill.png`).set('Content-Type', 'image/png').send(png);
    assert.equal(up.status, 201, JSON.stringify(up.body));
    assert.equal(up.body.data.receipt.filename, 'bill.png');
    assert.equal(up.body.data.receipt.mimeType, 'image/png');
    assert.equal((await api().get(`/api/expenses/${e.id}/receipt`)).status, 401);
    assert.equal((await api(sales).get(`/api/expenses/${e.id}/receipt`)).status, 403);
    const dl = await api(viewer).get(`/api/expenses/${e.id}/receipt`);
    assert.equal(dl.status, 200);
    assert.equal(dl.headers['content-type'], 'image/png');
    const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(30, 2)]);
    const rp = await api(acc).post(`/api/expenses/${e.id}/receipt`).set('Content-Type', 'application/pdf').send(pdf);
    assert.equal(rp.body.data.receipt.mimeType, 'application/pdf');
    assert.equal(fs.readdirSync(path.join(process.env.UPLOAD_DIR, 'expenses')).filter((f) => f.startsWith(e.id)).length, 1);
    assert.equal((await api(acc).delete(`/api/expenses/${e.id}/receipt`)).status, 200);
    assert.equal((await api(viewer).get(`/api/expenses/${e.id}/receipt`)).status, 404);
  });
  it('over 5 MB is refused', async () => {
    const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(5 * 1024 * 1024 + 10, 3)]);
    const r = await api(acc).post(`/api/expenses/${e.id}/receipt`).set('Content-Type', 'application/pdf').send(big);
    assert.equal(r.status, 413);
  });
});

describe('monthly cards', () => {
  it('this month per currency, last month, top category per currency', async () => {
    const r = await api(viewer).get('/api/expenses/summary');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.thisMonth.kz > 0);
    assert.ok(r.body.count > 0);
    assert.ok(r.body.topCategory.kz && r.body.topCategory.kz.category);
    assert.equal((await api(viewer).get('/api/expenses/summary?month=2026-13')).status, 400);
    const old = await api(viewer).get('/api/expenses/summary?month=2001-05');
    assert.equal(old.body.thisMonth.kz, 0);
    assert.equal(old.body.topCategory.kz, null);
    assert.equal((await api(sales).get('/api/expenses/summary')).status, 403);
  });
});
