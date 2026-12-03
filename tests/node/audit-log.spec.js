const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');
const ExcelJS = require('exceljs');

let admin, mgr, acc, sales, viewer, salesUser, cust, sup, inv, col, box;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  acc = (await makeUser('ACCOUNTANT')).token;
  ({ token: sales, user: salesUser } = await makeUser('SALES'));
  viewer = (await makeUser('VIEWER')).token;
  const p = await seed.product(admin, { openingStock: 50 });
  cust = await seed.customer(admin, { name: 'Ahmed Al Trading', type: 'CREDIT', creditLimitUsd: '1000' });
  sup = await seed.supplier(admin, { type: 'LOCAL', name: 'Al Noor Supplies' });
  box = await Cashbox.create({ name: 'Audit USD box', currency: 'USD', balance: 1000 });
  inv = (await api(sales).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', items: [{ productId: p.id, quantity: 2 }] })).body.data;
  assert.ok(inv && inv.id, JSON.stringify(inv));
  col = (await api(acc).post('/api/collections').send({ customerId: cust.id, cashboxId: String(box._id), amount: 5, applyMode: 'SPECIFIC_INVOICES', allocations: [{ invoiceId: inv.id, amount: 5 }] })).body.data;
  assert.ok(col && col.id, JSON.stringify(col));
  assert.equal((await api(acc).post('/api/purchases/local').send({ supplierId: sup.id, items: [{ productId: p.id, quantity: 1, unitCost: 1 }] })).status, 400, 'a USD product is not a local purchase; the audit rows below come from the invoice and the collection');
});
after(disconnect);

const bin = (res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); };
const get = (t, url) => api(t).get(url).buffer(true).parse(bin);

describe('audit log: who sees it', () => {
  it('SUPER_ADMIN only', async () => {
    assert.equal((await api().get('/api/audit-logs')).status, 401);
    assert.equal((await api(mgr).get('/api/audit-logs')).status, 403, 'a manager no longer reads the audit log');
    assert.equal((await api(acc).get('/api/audit-logs')).status, 403);
    assert.equal((await api(sales).get('/api/audit-logs')).status, 403);
    assert.equal((await api(viewer).get('/api/audit-logs')).status, 403);
    assert.equal((await api(admin).get('/api/audit-logs')).status, 200);
    assert.equal((await api(mgr).get('/api/audit-logs/meta')).status, 403);
    assert.equal((await api(admin).get('/api/audit-logs/meta')).status, 200);
  });
});

describe('audit log: what a row carries', () => {
  it('type, reference, party, amount in its own currency, user and time', async () => {
    const r = await api(admin).get('/api/audit-logs?type=Invoice&action=CREATE');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.total, 1);
    const row = r.body.data[0];
    assert.equal(row.typeCode, 'Invoice');
    assert.equal(row.type, 'Sales invoice');
    assert.equal(row.typeAr, 'فاتورة بيع');
    assert.equal(row.reference, inv.number);
    assert.equal(row.party, 'Ahmed Al Trading');
    assert.equal(row.currency, 'USD');
    assert.equal(row.amount, inv.total.usd);
    assert.equal(row.userName, 'Test SALES');
    assert.ok(row.timestamp);
    const c = (await api(admin).get('/api/audit-logs?type=Collection')).body.data[0];
    assert.equal(c.party, 'Ahmed Al Trading');
    assert.equal(c.currency, 'USD');
    assert.equal(c.amount, 5);
  });
  it('the page defaults to ten rows and reports the pages', async () => {
    const r = await api(admin).get('/api/audit-logs');
    assert.equal(r.body.limit, 10);
    assert.equal(r.body.page, 1);
    assert.ok(r.body.pages >= 1);
    assert.equal(r.body.count, r.body.data.length);
  });
});

describe('audit log: filters', () => {
  it('type accepts the code or the name shown on the page', async () => {
    assert.equal((await api(admin).get('/api/audit-logs?type=Invoice')).body.total, 1);
    assert.equal((await api(admin).get('/api/audit-logs?type=Sales%20invoice')).body.total, 1);
    assert.equal((await api(admin).get('/api/audit-logs?type=Nope')).status, 400);
  });
  it('user, action and currency', async () => {
    const byUser = await api(admin).get(`/api/audit-logs?user=${salesUser._id}`);
    assert.ok(byUser.body.total >= 1);
    assert.ok(byUser.body.data.every((r) => r.performedById === String(salesUser._id)));
    assert.equal((await api(admin).get(`/api/audit-logs?performedBy=${salesUser._id}`)).body.total, byUser.body.total, 'the old name still works');
    assert.equal((await api(admin).get('/api/audit-logs?user=bad')).status, 400);
    const creates = await api(admin).get('/api/audit-logs?action=create');
    assert.ok(creates.body.total >= 2);
    assert.ok(creates.body.data.every((r) => r.action === 'CREATE'));
    assert.equal((await api(admin).get('/api/audit-logs?action=nope')).status, 400);
    const usd = await api(admin).get('/api/audit-logs?currency=USD');
    assert.ok(usd.body.total >= 2);
    assert.ok(usd.body.data.every((r) => r.currency === 'USD'));
    assert.equal((await api(admin).get('/api/audit-logs?currency=Kz')).body.total, 0);
    assert.equal((await api(admin).get('/api/audit-logs?currency=EUR')).status, 400);
  });
  it('search covers the reference and the party', async () => {
    const byRef = await api(admin).get(`/api/audit-logs?q=${encodeURIComponent(inv.number)}`);
    assert.ok(byRef.body.total >= 1, 'the invoice reference is found');
    assert.ok(byRef.body.data.every((r) => r.reference.includes(inv.number)));
    const byParty = await api(admin).get('/api/audit-logs?q=Al%20Trading');
    assert.ok(byParty.body.total >= 2, 'rows that name the customer are found by name');
    assert.ok(byParty.body.data.every((r) => /Al Trading/i.test(r.party) || /Al Trading/i.test(r.reference)));
    assert.equal((await api(admin).get('/api/audit-logs?q=Nothing%20Here')).body.total, 0);
  });
  it('period, from and to', async () => {
    const week = await api(admin).get('/api/audit-logs?period=7d');
    assert.ok(week.body.total >= 2);
    assert.equal((await api(admin).get('/api/audit-logs?period=today')).body.total, week.body.total, 'everything here was written today');
    assert.equal((await api(admin).get('/api/audit-logs?period=nope')).status, 400);
    const today = new Date().toISOString().slice(0, 10);
    assert.equal((await api(admin).get(`/api/audit-logs?from=${today}&to=${today}`)).body.total, week.body.total);
    assert.equal((await api(admin).get('/api/audit-logs?to=2000-01-01')).body.total, 0);
    assert.equal((await api(admin).get(`/api/audit-logs?from=${today}&to=2000-01-01`)).status, 400);
  });
  it('paging walks the rows without repeating them', async () => {
    const p1 = await api(admin).get('/api/audit-logs?limit=1&page=1');
    const p2 = await api(admin).get('/api/audit-logs?limit=1&page=2');
    assert.equal(p1.body.count, 1);
    assert.equal(p2.body.count, 1);
    assert.notEqual(p1.body.data[0].id, p2.body.data[0].id);
    assert.equal(p1.body.pages, p2.body.pages);
  });
  it('meta gives the drop-downs', async () => {
    const m = (await api(admin).get('/api/audit-logs/meta')).body.data;
    const invoice = m.types.find((t) => t.code === 'Invoice');
    assert.equal(invoice.label, 'Sales invoice');
    assert.equal(invoice.labelAr, 'فاتورة بيع');
    assert.ok(m.users.some((u) => u.name === 'Test SALES'));
    assert.ok(m.actions.includes('CREATE'));
    assert.equal(m.periods.length, 4);
  });
});

describe('audit log: export', () => {
  it('Excel and PDF, Arabic and English, with the same filters', async () => {
    assert.equal((await api().get('/api/audit-logs/export')).status, 401);
    assert.equal((await api(mgr).get('/api/audit-logs/export')).status, 403);
    const x = await get(admin, '/api/audit-logs/export?format=xlsx&lang=ar&type=Invoice');
    assert.equal(x.status, 200, JSON.stringify(x.body && x.body.toString && x.body.toString().slice(0, 200)));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.body);
    assert.equal(wb.worksheets[0].views[0].rightToLeft, true);
    const pdf = await get(admin, '/api/audit-logs/export?lang=en');
    assert.equal(pdf.status, 200);
    assert.equal(pdf.body.slice(0, 5).toString(), '%PDF-');
  });
});
