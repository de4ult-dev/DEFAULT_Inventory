const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');
const ExcelJS = require('exceljs');

let admin, viewer, sales, doc = {};
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  viewer = (await makeUser('VIEWER')).token;
  sales = (await makeUser('SALES')).token;
  const p = await seed.product(admin, { name: 'شاشة Monitor', openingStock: 100, prices: { cash: 100, credit: 120, wholesale: 90 } });
  const cust = await seed.customer(admin, { name: 'أحمد عصام', type: 'CREDIT' });
  const sup = await seed.supplier(admin, { name: 'مورد Supplier' });
  const box = await Cashbox.create({ name: 'Kz box', currency: 'Kz', balance: 100000 });
  const boxUsd = await Cashbox.create({ name: 'USD box', currency: 'USD', balance: 0 });
  const loc = await seed.supplier(admin, { name: 'مورد محلي Local', type: 'LOCAL' });
  const inv = (await api(admin).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', items: [{ productId: p.id, quantity: 4 }] })).body.data;
  doc.return = (await api(admin).post('/api/returns').send({ invoiceId: inv.id, items: [{ productId: p.id, quantity: 1 }] })).body.data;
  const col = await api(admin).post('/api/collections').send({ customerId: cust.id, cashboxId: String(boxUsd._id), amount: 100, applyMode: 'SPECIFIC_INVOICES', allocations: [{ invoiceId: inv.id, amount: 100 }] });
  doc.collection = col.body.data;
  const pr = await api(admin).post('/api/supplier-payments').send({ supplierId: loc.id, cashboxId: String(box._id), amount: 500, confirmOverpay: true }); doc.payment = pr.body.data;
  doc.container = (await api(admin).post('/api/containers').send({ supplierId: sup.id, containerNumber: 'MSKU-77', departureDate: '2026-11-01', estimatedArrival: '2026-12-15', items: [{ productId: p.id, quantity: 10, unitCost: 10 }] })).body.data;
  const cust2 = await seed.customer(admin, { name: 'Worker Co' });
  doc.transfer = (await api(admin).post('/api/transfers').send({ customerId: cust2.id, productId: p.id, quantity: 2 })).body.data;
});
after(disconnect);

const bin = (res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); };
const get = (t, url) => api(t).get(url).buffer(true).parse(bin);

const CASES = [
  ['returns', 'return', /filename="Return-/],
  ['collections', 'collection', /filename="Collection-/],
  ['supplier-payments', 'payment', /filename="SupplierPayment-/],
  ['containers', 'container', /filename="Container-/],
  ['transfers', 'transfer', /filename="Transfer-/],
];

describe('export: other documents', () => {
  for (const [path, key, name] of CASES) {
    it(`${path}: PDF and Excel, English and Arabic; bad id 400, unknown 404, no login 401`, async () => {
      const d = doc[key];
      assert.ok(d && d.id, `${key} was created: ${JSON.stringify(d)}`);
      assert.equal((await api().get(`/api/${path}/${d.id}/export`)).status, 401);
      assert.equal((await api(admin).get(`/api/${path}/bad/export`)).status, 400);
      assert.equal((await api(admin).get(`/api/${path}/64b000000000000000000000/export`)).status, 404);
      for (const lang of ['en', 'ar']) {
        const r = await get(admin, `/api/${path}/${d.id}/export?lang=${lang}`);
        assert.equal(r.status, 200, `${path} ${lang}`);
        assert.equal(r.body.slice(0, 5).toString(), '%PDF-');
        assert.match(r.headers['content-disposition'], name);
      }
      const x = await get(admin, `/api/${path}/${d.id}/export?format=xlsx&lang=ar`);
      assert.equal(x.status, 200);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(x.body);
      assert.equal(wb.worksheets[0].views[0].rightToLeft, true);
    });
  }
  it('the same read rules as the document itself (supplier payments: a salesperson is refused)', async () => {
    assert.equal((await api(sales).get(`/api/supplier-payments/${doc.payment.id}`)).status, 403);
    assert.equal((await api(sales).get(`/api/supplier-payments/${doc.payment.id}/export`)).status, 403);
    assert.equal((await get(viewer, `/api/supplier-payments/${doc.payment.id}/export`)).status, 200);
  });
  it('money stays in its own currency: a USD collection exports as a USD amount only', async () => {
    const x = await get(admin, `/api/collections/${doc.collection.id}/export?format=xlsx&lang=en`);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.body);
    let usd = null; let kz = null;
    wb.worksheets[0].eachRow((row) => {
      if (row.getCell(2).numFmt === '#,##0.00 "USD"') { usd = row.getCell(2).value; kz = row.getCell(3).value; }
    });
    assert.equal(usd, 100);
    assert.equal(kz, 0);
  });
});
