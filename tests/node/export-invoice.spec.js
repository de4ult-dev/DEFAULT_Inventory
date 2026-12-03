const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const ExcelJS = require('exceljs');
const T = require('../../src/shared/export/text');

let admin, viewer, inv;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  viewer = (await makeUser('VIEWER')).token;
  await api(admin).put('/api/settings').send({ company: { name: 'شركة النور Al Nour', phone: '+244 923 456 789', city: 'Luanda' }, invoiceFooter: 'شكراً لكم. Thank you.' });
  const p = await seed.product(admin, { name: 'شاشة Monitor', openingStock: 50, prices: { cash: 100, credit: 120, wholesale: 90 } });
  const c = await seed.customer(admin, { name: 'أحمد عصام', type: 'CREDIT' });
  const r = await api(admin).post('/api/invoices').send({ customerId: c.id, type: 'CREDIT', notes: 'ملاحظة note', items: [{ productId: p.id, quantity: 3 }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  inv = r.body.data;
});
after(disconnect);

const bin = (res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); };
const get = (t, url, headers = {}) => { let r = api(t).get(url).buffer(true).parse(bin); for (const [k, v] of Object.entries(headers)) r = r.set(k, v); return r; };

describe('export: invoice', () => {
  it('needs a login, a valid id and a known format', async () => {
    assert.equal((await api().get(`/api/invoices/${inv.id}/export`)).status, 401);
    assert.equal((await api(admin).get('/api/invoices/bad/export')).status, 400);
    assert.equal((await api(admin).get('/api/invoices/64b000000000000000000000/export')).status, 404);
    assert.equal((await api(admin).get(`/api/invoices/${inv.id}/export?format=doc`)).status, 400);
  });
  it('same permission as reading: a viewer may export', async () => {
    const r = await get(viewer, `/api/invoices/${inv.id}/export`);
    assert.equal(r.status, 200);
  });
  it('PDF by default, in English or Arabic, with the right headers', async () => {
    const en = await get(admin, `/api/invoices/${inv.id}/export?format=pdf`);
    assert.equal(en.status, 200);
    assert.match(en.headers['content-type'], /application\/pdf/);
    assert.equal(en.body.slice(0, 5).toString(), '%PDF-');
    assert.match(en.headers['content-disposition'], /Invoice-INV-\d+\.pdf/);
    assert.equal(en.headers['content-language'], 'en');
    const ar = await get(admin, `/api/invoices/${inv.id}/export?format=pdf`, { 'Accept-Language': 'ar-EG,ar;q=0.9' });
    assert.equal(ar.headers['content-language'], 'ar');
    assert.equal(ar.body.slice(0, 5).toString(), '%PDF-');
    const q = await get(admin, `/api/invoices/${inv.id}/export?lang=ar`, { 'Accept-Language': 'en' });
    assert.equal(q.headers['content-language'], 'ar', '?lang wins over the header');
    assert.notDeepEqual(ar.body, en.body);
  });
  it('Excel: numbers stay numbers, one column per currency, Arabic sheet is right-to-left', async () => {
    const r = await get(admin, `/api/invoices/${inv.id}/export?format=xlsx&lang=ar`);
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /spreadsheetml/);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.body);
    const ws = wb.worksheets[0];
    assert.equal(ws.views[0].rightToLeft, true);
    let usdTotal = null;
    ws.eachRow((row) => { if (row.getCell(2).numFmt === '#,##0.00 "USD"') usdTotal = row.getCell(2).value; });
    assert.equal(usdTotal, 360, 'first totals row is the invoice total in USD');
    const all = [];
    ws.eachRow((row) => row.eachCell((c) => all.push(String(c.value))));
    assert.ok(all.some((v) => v.includes('أحمد عصام')), 'Arabic customer name is in the sheet');
    assert.ok(all.some((v) => v.includes('شركة النور')), 'company header from settings');
    const en = await get(admin, `/api/invoices/${inv.id}/export?format=xlsx&lang=en`);
    const wb2 = new ExcelJS.Workbook();
    await wb2.xlsx.load(en.body);
    assert.equal(wb2.worksheets[0].views[0].rightToLeft, false);
  });
  it('mixed Arabic and Latin text is split into runs the right way round', () => {
    const r = T.runs('رقم INV-001 للعميل', true);
    assert.deepEqual(r.map((x) => x.rtl), [true, false, true]);
    assert.equal(r[1].text.trim(), 'INV-001');
    assert.deepEqual(T.visual('رقم INV-001 للعميل', true).map((x) => x.rtl), [true, false, true]);
    assert.equal(T.runs('+244 923', true).every((x) => !x.rtl), true, 'a phone number never goes into the Arabic font');
  });
});
