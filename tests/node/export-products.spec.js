const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const ExcelJS = require('exceljs');

let admin, viewer, usdProduct, kzProduct;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  viewer = (await makeUser('VIEWER')).token;
  usdProduct = (await api(admin).post('/api/products').send({
    name: 'Cable 2m', nameAr: 'كابل ٢ متر', sku: 'EXP-CAB', barcode: '6001112223334', category: 'ExportCables',
    currency: 'USD', cost: 2, prices: { cash: 5 }, openingStock: 10,
  })).body.data;
  kzProduct = (await api(admin).post('/api/products').send({
    name: 'Chair', sku: 'EXP-CHAIR', category: 'ExportFurniture', currency: 'Kz', cost: 100, prices: { cash: 150 }, openingStock: 3,
  })).body.data;
});
after(disconnect);

const bin = (res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); };
const get = (t, url) => api(t).get(url).buffer(true).parse(bin);
const rowsOf = async (buf) => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.worksheets[0];
  const out = [];
  ws.eachRow((r) => out.push(r.values.slice(1)));
  return { ws, out };
};
const flat = (out) => out.map((r) => r.map((v) => (v === null || v === undefined ? '' : String(v))).join(' | ')).join('\n');

describe('export: product list', () => {
  it('needs a login and a known format', async () => {
    assert.equal((await api().get('/api/products/export')).status, 401);
    assert.equal((await api(admin).get('/api/products/export?format=csv')).status, 400);
  });

  it('Excel: every column, money kept as numbers per currency, stock value per currency', async () => {
    const x = await get(viewer, '/api/products/export?format=xlsx&lang=en');
    assert.equal(x.status, 200);
    const { out, ws } = await rowsOf(x.body);
    const text = flat(out);
    assert.match(text, /Products list/);
    const header = out.find((r) => r[0] === 'SKU');
    assert.deepEqual(header.slice(0, 8), ['SKU', 'Barcode', 'Product', 'Category', 'Stock', 'Cost', 'Price', 'Value']);
    const cab = out.find((r) => r[0] === 'EXP-CAB');
    assert.equal(cab[1], '6001112223334');
    assert.equal(cab[2], 'Cable 2m');
    assert.equal(cab[3], 'ExportCables');
    assert.equal(cab[4], 10);
    assert.equal(cab[5], 2); // cost, in the product's own currency
    assert.equal(cab[6], 5); // cash price
    assert.equal(cab[7], 20); // 10 units x cost 2
    const chair = out.find((r) => r[0] === 'EXP-CHAIR');
    assert.equal(chair[5], 100);
    assert.equal(chair[7], 300); // 3 units x cost 100
    // each amount cell carries its own currency, so a Kz row never reads as USD
    ws.eachRow((r) => {
      if (r.getCell(1).value === 'EXP-CAB') assert.match(r.getCell(6).numFmt, /USD/);
      if (r.getCell(1).value === 'EXP-CHAIR') assert.match(r.getCell(6).numFmt, /Kz/);
    });
    // the total is one figure per currency, never added together
    let total = null;
    ws.eachRow((r) => { if (r.getCell(1).value === 'Stock value') total = r; });
    assert.ok(total, 'stock value row is missing');
    assert.equal(total.getCell(2).value, 20);
    assert.equal(total.getCell(3).value, 300);
  });

  it('Excel, Arabic: the Arabic name and the Arabic headings', async () => {
    const x = await get(admin, '/api/products/export?format=xlsx&lang=ar');
    const { out } = await rowsOf(x.body);
    const text = flat(out);
    assert.match(text, /قائمة المنتجات/);
    const cab = out.find((r) => r[0] === 'EXP-CAB');
    assert.equal(cab[2], 'كابل ٢ متر');
    // a product without an Arabic name keeps its own name
    assert.equal(out.find((r) => r[0] === 'EXP-CHAIR')[2], 'Chair');
  });

  it('the filters of the list apply to the file', async () => {
    const x = await get(admin, '/api/products/export?format=xlsx&category=ExportFurniture');
    const text = flat((await rowsOf(x.body)).out);
    assert.match(text, /EXP-CHAIR/);
    assert.ok(!text.includes('EXP-CAB'));
    const low = flat((await rowsOf((await get(admin, '/api/products/export?format=xlsx&lowStock=true')).body)).out);
    assert.match(low, /EXP-CHAIR/); // 3 units is under the limit
    assert.ok(!low.includes('EXP-CAB')); // 10 units is not
    const search = flat((await rowsOf((await get(admin, '/api/products/export?format=xlsx&search=6001112223334')).body)).out);
    assert.match(search, /EXP-CAB/);
    assert.ok(!search.includes('EXP-CHAIR'));
  });

  it('PDF in both languages', async () => {
    const en = await get(admin, '/api/products/export?lang=en');
    assert.equal(en.status, 200);
    assert.equal(en.body.slice(0, 5).toString(), '%PDF-');
    const ar = await get(admin, '/api/products/export?lang=ar');
    assert.equal(ar.body.slice(0, 5).toString(), '%PDF-');
    assert.ok(ar.body.length > 1000);
  });
});
