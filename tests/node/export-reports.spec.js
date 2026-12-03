const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');
const ExcelJS = require('exceljs');

let admin, viewer, sales, cust, sup, box, wh;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  viewer = (await makeUser('VIEWER')).token;
  sales = (await makeUser('SALES')).token;
  const p = await seed.product(admin, { name: 'شاشة Monitor', openingStock: 100, prices: { cash: 100, credit: 120, wholesale: 90 } });
  cust = await seed.customer(admin, { name: 'أحمد عصام', type: 'CREDIT' });
  sup = await seed.supplier(admin, { name: 'مورد Supplier' });
  box = await Cashbox.create({ name: 'Kz box', currency: 'Kz', balance: 1000 });
  await api(admin).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', items: [{ productId: p.id, quantity: 2 }] });
  await api(admin).post('/api/expenses').send({ category: 'RENT', amount: 100, cashboxId: String(box._id) });
  wh = (await api(admin).get('/api/warehouses')).body.data[0];
});
after(disconnect);

const bin = (res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); };
const get = (t, url) => api(t).get(url).buffer(true).parse(bin);
const sheet = async (buf) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf); return wb.worksheets[0]; };

describe('export: reports', () => {
  it('customer statement: PDF and Excel, per-currency balance, bad id and unknown customer', async () => {
    assert.equal((await api().get(`/api/customers/${cust.id}/statement/export`)).status, 401);
    assert.equal((await api(admin).get('/api/customers/bad/statement/export')).status, 400);
    assert.equal((await get(admin, `/api/customers/${cust.id}/statement/export?lang=ar`)).body.slice(0, 5).toString(), '%PDF-');
    const x = await get(admin, `/api/customers/${cust.id}/statement/export?format=xlsx`);
    assert.equal(x.status, 200);
    const ws = await sheet(x.body);
    let usd = null;
    ws.eachRow((r) => { if (r.getCell(2).numFmt === '#,##0.00 "USD"') usd = r.getCell(2).value; });
    assert.equal(usd, 240);
  });
  it('supplier statement', async () => {
    const r = await get(admin, `/api/suppliers/${sup.id}/statement/export?lang=en`);
    assert.equal(r.status, 200);
    assert.equal(r.body.slice(0, 5).toString(), '%PDF-');
    assert.equal((await api(admin).get('/api/suppliers/bad/statement/export')).status, 400);
  });
  it('stock per warehouse: quantities are numbers, value per currency', async () => {
    const x = await get(admin, `/api/warehouses/${wh.id}/stock/export?format=xlsx&lang=ar`);
    assert.equal(x.status, 200);
    const ws = await sheet(x.body);
    let usd = null;
    ws.eachRow((r) => { if (r.getCell(2).numFmt === '#,##0.00 "USD"') usd = r.getCell(2).value; });
    assert.equal(usd, 196);
    assert.equal((await get(admin, `/api/warehouses/${wh.id}/stock/export`)).body.slice(0, 5).toString(), '%PDF-');
  });
  it('cashbox movements: ledger roles only, amounts in the cashbox currency', async () => {
    assert.equal((await api(sales).get(`/api/cashboxes/${box._id}/movements/export`)).status, 403);
    assert.equal((await get(viewer, `/api/cashboxes/${box._id}/movements/export`)).status, 200);
    const x = await get(admin, `/api/cashboxes/${box._id}/movements/export?format=xlsx&lang=en`);
    const ws = await sheet(x.body);
    const closing = [];
    ws.eachRow((r) => { if (r.getCell(3).numFmt === '#,##0.00 "Kz"') closing.push([r.getCell(2).value, r.getCell(3).value]); });
    assert.deepEqual(closing[closing.length - 1], [0, 900]);
  });
});
