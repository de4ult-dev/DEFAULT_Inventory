// Every role that can write, one row each: the audit page has to name the person and the role they acted with,
// and the user filter has to keep them apart. VIEWER cannot write anything, so no row can ever name one.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');
const ExcelJS = require('exceljs');

let admin, mgr, acc, sales, wh, viewer, users = {}, cust, box, inv;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  ({ token: mgr, user: users.MANAGER } = await makeUser('MANAGER'));
  ({ token: acc, user: users.ACCOUNTANT } = await makeUser('ACCOUNTANT'));
  ({ token: sales, user: users.SALES } = await makeUser('SALES'));
  ({ token: wh, user: users.WAREHOUSE } = await makeUser('WAREHOUSE'));
  ({ token: viewer, user: users.VIEWER } = await makeUser('VIEWER'));

  // One write per role, each of which the audit log records.
  const p = await seed.product(admin, { openingStock: 20 }); // SUPER_ADMIN
  cust = await seed.customer(sales, { name: 'Mixed Roles Customer', type: 'CREDIT' }); // SALES: Customer CREATE
  box = await Cashbox.create({ name: 'Roles box', currency: 'USD', balance: 1000 });
  inv = (await api(sales).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', items: [{ productId: p.id, quantity: 1 }] })).body.data;
  assert.ok(inv && inv.id, JSON.stringify(inv));
  assert.equal((await api(acc).post('/api/collections').send({ customerId: cust.id, cashboxId: String(box._id), amount: 1, applyMode: 'SPECIFIC_INVOICES', allocations: [{ invoiceId: inv.id, amount: 1 }] })).status, 201);
  assert.equal((await api(acc).post('/api/expenses').send({ category: 'RENT', currency: 'USD', amount: 10, cashboxId: String(box._id) })).status, 201); // ACCOUNTANT: Expense CREATE
  const exp = (await api(acc).post('/api/expenses').send({ category: 'RENT', currency: 'USD', amount: 20, cashboxId: String(box._id) })).body.data;
  assert.equal((await api(mgr).post(`/api/expenses/${exp.id}/approve`).send({})).status, 200); // MANAGER: Expense UPDATE
  assert.equal((await api(wh).post('/api/products').send({ name: 'Warehouse item', sku: `WH-${Date.now()}`, price: 3, openingStock: 2 })).status, 201); // WAREHOUSE: Product CREATE
});
after(disconnect);

const bin = (res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); };
const get = (t, url) => api(t).get(url).buffer(true).parse(bin);

describe('audit log: every role that writes', () => {
  it('each row names the person and the role that acted', async () => {
    const rows = (await api(admin).get('/api/audit-logs?limit=200')).body.data;
    const byRole = {};
    for (const r of rows) if (r.userRole) byRole[r.userRole] = (byRole[r.userRole] || 0) + 1;
    for (const role of ['SUPER_ADMIN', 'MANAGER', 'ACCOUNTANT', 'SALES', 'WAREHOUSE']) {
      assert.ok(byRole[role] > 0, `no row was written by a ${role}: ${JSON.stringify(byRole)}`);
    }
    // a row never carries a name without the role it acted with, and never a raw id in the name
    assert.ok(rows.every((r) => !r.performedById || (r.userName && r.userRole)));
    const salesRow = rows.find((r) => r.typeCode === 'Invoice');
    assert.equal(salesRow.userName, users.SALES.fullName);
    assert.equal(salesRow.userRole, 'SALES');
    for (const role of ['MANAGER', 'ACCOUNTANT', 'WAREHOUSE']) {
      const mine = rows.filter((r) => r.performedById === String(users[role]._id));
      assert.ok(mine.length > 0, `${role} wrote nothing`);
      assert.ok(mine.every((r) => r.userRole === role && r.userName === users[role].fullName), `${role} rows carry the wrong name or role`);
    }
    const whRow = rows.find((r) => r.typeCode === 'Product' && r.action === 'CREATE' && r.performedById === String(users.WAREHOUSE._id));
    assert.ok(whRow, 'the product the warehouse user created is not in the log');
  });

  it('expense and cashbox movement rows name the cashbox, never its id', async () => {
    const rows = (await api(admin).get('/api/audit-logs?limit=200')).body.data;
    const expenses = rows.filter((r) => r.typeCode === 'Expense');
    const moves = rows.filter((r) => r.typeCode === 'CashMove');
    assert.ok(expenses.length >= 2 && moves.length >= 2, JSON.stringify({ expenses: expenses.length, moves: moves.length }));
    for (const r of [...expenses, ...moves]) {
      assert.equal(r.party, 'Roles box', `${r.typeCode} ${r.action} has party ${JSON.stringify(r.party)}`);
      assert.ok(!/^[0-9a-f]{24}$/i.test(r.party), 'a raw id is never the party');
    }
  });

  it('the user filter keeps the rows of one person apart', async () => {
    for (const [role, user] of Object.entries(users)) {
      if (role === 'VIEWER') continue;
      const r = await api(admin).get(`/api/audit-logs?user=${user._id}&limit=200`);
      assert.equal(r.status, 200);
      assert.ok(r.body.total > 0, `${role} has no rows`);
      assert.ok(r.body.data.every((x) => x.performedById === String(user._id) && x.userRole === role));
      const all = (await api(admin).get('/api/audit-logs?limit=200')).body.total;
      assert.ok(r.body.total < all, `${role} holds every row, so the filter does nothing`);
    }
    // two people, two filters, no overlap
    const a = (await api(admin).get(`/api/audit-logs?user=${users.SALES._id}&limit=200`)).body.data.map((r) => r.id);
    const b = (await api(admin).get(`/api/audit-logs?user=${users.ACCOUNTANT._id}&limit=200`)).body.data.map((r) => r.id);
    assert.equal(a.filter((id) => b.includes(id)).length, 0);
  });

  it('meta lists each person once, with the role', async () => {
    const m = (await api(admin).get('/api/audit-logs/meta')).body.data;
    for (const role of ['MANAGER', 'ACCOUNTANT', 'SALES', 'WAREHOUSE']) {
      const u = m.users.find((x) => x.id === String(users[role]._id));
      assert.ok(u, `${role} is missing from the user drop-down`);
      assert.equal(u.name, users[role].fullName);
      assert.equal(u.role, role);
      assert.ok(u.count > 0);
    }
    assert.equal(m.users.filter((u) => u.name === users.SALES.fullName).length, 1);
  });

  it('a viewer can never be named in the log, because a viewer cannot write', async () => {
    const attempts = [
      await api(viewer).post('/api/products').send({ name: 'Nope', sku: `V-${Date.now()}`, price: 1 }),
      await api(viewer).post('/api/customers').send({ name: 'Nope' }),
      await api(viewer).post('/api/expenses').send({ category: 'RENT', currency: 'USD', amount: 1, cashboxId: String(box._id) }),
      await api(viewer).post('/api/invoices').send({ customerId: cust.id, type: 'CASH', items: [] }),
      await api(viewer).put('/api/settings').send({ invoiceFooter: 'nope' }),
    ];
    assert.ok(attempts.every((r) => r.status === 403), attempts.map((r) => r.status).join(','));
    const rows = (await api(admin).get('/api/audit-logs?limit=200')).body.data;
    assert.equal(rows.filter((r) => r.performedById === String(users.VIEWER._id)).length, 0);
  });

  it('every other role is refused the page, the meta and the export', async () => {
    for (const token of [mgr, acc, sales, wh, viewer]) {
      assert.equal((await api(token).get('/api/audit-logs')).status, 403);
      assert.equal((await api(token).get('/api/audit-logs/meta')).status, 403);
      assert.equal((await api(token).get('/api/audit-logs/export')).status, 403);
      assert.equal((await api(token).get(`/api/audit-logs?user=${users.SALES._id}`)).status, 403);
    }
    assert.equal((await api(admin).get('/api/audit-logs')).status, 200);
  });

  it('the export carries the name and the role of each row', async () => {
    const x = await get(admin, '/api/audit-logs/export?format=xlsx&lang=en');
    assert.equal(x.status, 200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.body);
    const cells = [];
    wb.worksheets[0].eachRow((r) => r.eachCell((c) => cells.push(String(c.value || ''))));
    const text = cells.join('\n');
    for (const role of ['MANAGER', 'ACCOUNTANT', 'SALES', 'WAREHOUSE']) {
      assert.match(text, new RegExp(`\\(${role}\\)`), `${role} is missing from the export`);
    }
    const pdf = await get(admin, '/api/audit-logs/export?lang=ar');
    assert.equal(pdf.body.slice(0, 5).toString(), '%PDF-');
  });
});
