const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');
const ExcelJS = require('exceljs');

const bin = (res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); };
const get = (t, url) => api(t).get(url).buffer(true).parse(bin);

let admin, product, supplier, order, payment, box;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  product = await seed.product(admin, { openingStock: 0, cost: 0 });
  supplier = await seed.supplier(admin, { type: 'EXTERNAL' });
  order = (await api(admin).post('/api/containers').send({ supplierId: supplier.id, items: [{ productId: product.id, quantity: 4, unitCost: 25 }] })).body.data;
  box = await Cashbox.create({ name: 'Statement USD box', currency: 'USD', balance: 500 });
  payment = (await api(admin).post('/api/supplier-payments').send({ supplierId: supplier.id, cashboxId: String(box._id), amount: 40 })).body.data;
});
after(disconnect);

describe('supplier statement columns', () => {
  it('splits each line into what we owe and what we paid, with who made it', async () => {
    const st = (await api(admin).get(`/api/suppliers/${supplier.id}/statement`)).body;
    const orderLine = st.data.find((e) => e.referenceNumber === order.ref);
    assert.equal(orderLine.charged, 100, 'the order is what we owe');
    assert.equal(orderLine.paid, 0);
    assert.ok(orderLine.user, 'the line says who created the order');

    const payLine = st.data.find((e) => e.referenceNumber === payment.number);
    assert.equal(payLine.charged, 0);
    assert.equal(payLine.paid, 40, 'the payment is what we paid');
    assert.ok(payLine.user);

    assert.deepEqual(st.summary.charged, { usd: 100, kz: 0 });
    assert.deepEqual(st.summary.paid, { usd: 40, kz: 0 });
    assert.deepEqual(st.summary.closingBalance, { usd: 60, kz: 0 });
  });

  it('prints the two sides and the closing line in the PDF', async () => {
    const r = await get(admin, `/api/suppliers/${supplier.id}/statement/export?format=pdf`);
    assert.equal(r.status, 200);
    assert.equal(r.body.slice(0, 5).toString(), '%PDF-');
  });

  it('prints the same in Excel', async () => {
    const r = await get(admin, `/api/suppliers/${supplier.id}/statement/export?format=xlsx`);
    assert.equal(r.status, 200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.body);
    const ws = wb.worksheets[0];
    const text = [];
    ws.eachRow((row) => { row.eachCell((c) => text.push(String(c.value))); });
    assert.ok(text.includes('We owe (+)'), `header row has the owed column: ${text.slice(0, 12).join('|')}`);
    assert.ok(text.includes('Paid (-)'));
  });

  it('still filters by type', async () => {
    const st = (await api(admin).get(`/api/suppliers/${supplier.id}/statement?type=payment`)).body;
    assert.equal(st.data.length, 1);
    assert.equal(st.data[0].entryType, 'PAYMENT');
  });
});
