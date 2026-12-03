const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'prod-img-'));

const { connect, disconnect, makeUser, api } = require('../helpers/http');

let admin, wh, sales, viewer, id;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  wh = (await makeUser('WAREHOUSE')).token;
  sales = (await makeUser('SALES')).token;
  viewer = (await makeUser('VIEWER')).token;
});
after(disconnect);

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 2)]);
const stamp = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;

describe('product barcode', () => {
  it('saved on create and update, shown in the list and the single product', async () => {
    const r = await api(admin).post('/api/products').send({ name: 'Scanner item', sku: `BAR${stamp()}`, barcode: ' 6001234567890 ', price: 10, openingStock: 4 });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    id = r.body.data.id;
    assert.equal(r.body.data.barcode, '6001234567890');
    assert.equal(r.body.data.image, null);
    assert.equal((await api(admin).get(`/api/products/${id}`)).body.data.barcode, '6001234567890');

    const up = await api(wh).put(`/api/products/${id}`).send({ barcode: '6009999999999' });
    assert.equal(up.body.data.barcode, '6009999999999');
    // clearing it is allowed and leaves the product without one
    assert.equal((await api(wh).put(`/api/products/${id}`).send({ barcode: '' })).body.data.barcode, '');
    await api(wh).put(`/api/products/${id}`).send({ barcode: '6001234567890' });
  });

  it('a second product cannot carry the same barcode', async () => {
    const r = await api(admin).post('/api/products').send({ name: 'Copy', sku: `COPY${stamp()}`, barcode: '6001234567890', price: 1 });
    assert.equal(r.status, 409);
    assert.match(r.body.message, /Barcode/);
    // two products without a barcode are never a duplicate of each other
    const a = await api(admin).post('/api/products').send({ name: 'No code A', sku: `NCA${stamp()}`, price: 1 });
    const b = await api(admin).post('/api/products').send({ name: 'No code B', sku: `NCB${stamp()}`, price: 1 });
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
  });

  it('search finds it, and a scan lands on it', async () => {
    const found = (await api(admin).get('/api/products?search=6001234567890')).body.data;
    assert.equal(found.length, 1);
    assert.equal(found[0].id, id);
    const scan = await api(viewer).get('/api/products/barcode/6001234567890');
    assert.equal(scan.status, 200);
    assert.equal(scan.body.data.id, id);
    assert.equal((await api(admin).get('/api/products/barcode/0000000000000')).status, 404);
    assert.equal((await api().get('/api/products/barcode/6001234567890')).status, 401);
  });
});

describe('product image', () => {
  it('needs a login and a write role, and only takes an image', async () => {
    assert.equal((await api().post(`/api/products/${id}/image`).set('Content-Type', 'image/png').send(png)).status, 401);
    assert.equal((await api(sales).post(`/api/products/${id}/image`).set('Content-Type', 'image/png').send(png)).status, 403);
    assert.equal((await api(admin).post(`/api/products/${id}/image`).send({ a: 1 })).status, 400);
    assert.equal((await api(admin).post(`/api/products/${id}/image`).set('Content-Type', 'image/png').send(Buffer.from('not an image at all'))).status, 400);
    // a PDF is a receipt, never a product picture
    assert.equal((await api(admin).post(`/api/products/${id}/image`).set('Content-Type', 'application/pdf').send(Buffer.from('%PDF-1.4\nxxxx'))).status, 400);
    assert.equal((await api(admin).post('/api/products/xyz/image').set('Content-Type', 'image/png').send(png)).status, 400);
    assert.equal((await api(admin).post('/api/products/64b000000000000000000000/image').set('Content-Type', 'image/png').send(png)).status, 404);
  });

  it('upload, download, replace, remove', async () => {
    const up = await api(wh).post(`/api/products/${id}/image?filename=front.png`).set('Content-Type', 'image/png').send(png);
    assert.equal(up.status, 201, JSON.stringify(up.body));
    assert.equal(up.body.data.image.filename, 'front.png');
    assert.equal(up.body.data.image.mimeType, 'image/png');
    assert.equal(up.body.data.image.url, `/api/products/${id}/image`);

    assert.equal((await api().get(`/api/products/${id}/image`)).status, 401);
    const dl = await api(viewer).get(`/api/products/${id}/image`);
    assert.equal(dl.status, 200);
    assert.equal(dl.headers['content-type'], 'image/png');

    // replacing keeps one file on the disk
    const rp = await api(admin).post(`/api/products/${id}/image`).set('Content-Type', 'image/jpeg').send(jpg);
    assert.equal(rp.body.data.image.mimeType, 'image/jpeg');
    assert.equal(fs.readdirSync(path.join(process.env.UPLOAD_DIR, 'products')).filter((f) => f.startsWith(id)).length, 1);

    assert.equal((await api(admin).delete(`/api/products/${id}/image`)).status, 200);
    assert.equal((await api(viewer).get(`/api/products/${id}/image`)).status, 404);
    assert.equal((await api(admin).delete(`/api/products/${id}/image`)).status, 404);
    assert.equal(fs.readdirSync(path.join(process.env.UPLOAD_DIR, 'products')).filter((f) => f.startsWith(id)).length, 0);
  });

  it('over 5 MB is refused', async () => {
    const big = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(5 * 1024 * 1024 + 10, 3)]);
    assert.equal((await api(admin).post(`/api/products/${id}/image`).set('Content-Type', 'image/png').send(big)).status, 413);
  });
});
