// The QR on a printed invoice: it carries the signed share link, printing makes one link, and a page opened
// through such a link never mints another.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { app, connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const ShareLink = require('../../src/modules/shares/shareLink');
const { mintShareUrl } = require('../../src/modules/shares/shares.controller');
const { qrGrid } = require('../../src/shared/export/qr');

let admin, cust, inv;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  cust = await seed.customer(admin, { type: 'CREDIT' });
  const p = await seed.product(admin, { openingStock: 10, prices: { cash: 10, credit: 10, wholesale: 10 } });
  inv = (await api(admin).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', items: [{ productId: p.id, quantity: 2 }] })).body.data;
});
after(disconnect);

const pdf = (token, url) => request(app).get(url).set('Authorization', `Bearer ${token}`)
  .buffer(true).parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });

describe('invoice QR: the link behind it', () => {
  it('the QR grid is a real code, not an empty box', () => {
    const { size, dark } = qrGrid('https://example.test/api/shares/public/abcdefghijklmnopqrstuvwxyz012345');
    assert.ok(size >= 21, `a QR is at least 21 modules, got ${size}`);
    let count = 0;
    for (let r = 0; r < size; r += 1) for (let c = 0; c < size; c += 1) if (dark(r, c)) count += 1;
    assert.ok(count > size, 'a code has plenty of dark modules');
  });

  it('printing an invoice makes one link, and ?qr=0 makes none', async () => {
    const before = await ShareLink.countDocuments({ docType: 'INVOICE', docId: inv.id });
    const printed = await pdf(admin, `/api/invoices/${inv.id}/export?lang=en`);
    assert.equal(printed.status, 200);
    assert.equal(await ShareLink.countDocuments({ docType: 'INVOICE', docId: inv.id }), before + 1);
    const plain = await pdf(admin, `/api/invoices/${inv.id}/export?lang=en&qr=0`);
    assert.equal(plain.status, 200);
    assert.equal(await ShareLink.countDocuments({ docType: 'INVOICE', docId: inv.id }), before + 1, 'no link for a page printed without a QR');
    const excel = await pdf(admin, `/api/invoices/${inv.id}/export?format=xlsx`);
    assert.equal(excel.status, 200);
    assert.equal(await ShareLink.countDocuments({ docType: 'INVOICE', docId: inv.id }), before + 1, 'a spreadsheet has no QR, so no link');
  });

  it('the link the QR carries opens the invoice with no login, and does not mint another', async () => {
    const req = { protocol: 'http', get: () => 'localhost:4000', headers: {} };
    const { url, link } = await mintShareUrl({ req, type: 'INVOICE', id: inv.id, number: inv.number, lang: 'en', user: (await require('../../src/modules/users/user').findOne({ role: 'SUPER_ADMIN' })).toObject() });
    assert.equal(link.docNumber, inv.number);
    const count = await ShareLink.countDocuments({ docType: 'INVOICE', docId: inv.id });
    const opened = await pdf(null, url.replace('http://localhost:4000', ''));
    assert.equal(opened.status, 200);
    assert.ok(opened.body.length > 1000, 'a PDF came back');
    assert.equal(await ShareLink.countDocuments({ docType: 'INVOICE', docId: inv.id }), count, 'opening a shared page does not create a link');
  });
});
