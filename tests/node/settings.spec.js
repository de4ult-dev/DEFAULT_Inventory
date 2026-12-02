const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const AuditLog = require('../../src/shared/models/auditLog');

let admin, mgr, sales;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  sales = (await makeUser('SALES')).token;
});
after(disconnect);

describe('settings', () => {
  it('login required; everyone signed in can read; only SUPER_ADMIN changes', async () => {
    assert.equal((await api().get('/api/settings')).status, 401);
    assert.equal((await api(sales).get('/api/settings')).status, 200);
    assert.equal((await api(mgr).put('/api/settings').send({ invoiceFooter: 'x' })).status, 403);
    assert.equal((await api(sales).put('/api/settings').send({ invoiceFooter: 'x' })).status, 403);
  });
  it('defaults: company name falls back to the first account, threshold 5', async () => {
    const r = await api(sales).get('/api/settings');
    assert.equal(r.body.data.company.name, 'Test Company');
    assert.equal(r.body.data.lowStockThreshold, 5);
    assert.equal(r.body.data.invoiceFooter, '');
  });
  it('updates part of it and keeps the rest; audited', async () => {
    const r = await api(admin).put('/api/settings').send({ company: { name: 'Default Lda', phone: '+244 900', email: 'INFO@Default.AO' }, invoiceFooter: 'Thank you' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.company.name, 'Default Lda');
    assert.equal(r.body.data.company.email, 'info@default.ao');
    const r2 = await api(admin).put('/api/settings').send({ company: { city: 'Luanda' } });
    assert.equal(r2.body.data.company.name, 'Default Lda');
    assert.equal(r2.body.data.company.city, 'Luanda');
    assert.equal(r2.body.data.invoiceFooter, 'Thank you');
    assert.equal((await api(sales).get('/api/settings')).body.data.company.phone, '+244 900');
    assert.equal(await AuditLog.countDocuments({ entityType: 'Settings', action: 'UPDATE' }), 2);
  });
  it('validates', async () => {
    const put = (b) => api(admin).put('/api/settings').send(b);
    assert.equal((await put({ company: { name: '  ' } })).status, 400);
    assert.equal((await put({ company: { email: 'nope' } })).status, 400);
    assert.equal((await put({ company: { logoUrl: 'javascript:alert(1)' } })).status, 400);
    assert.equal((await put({ company: { color: 'red' } })).status, 400);
    assert.equal((await put({ company: { phone: 5 } })).status, 400);
    assert.equal((await put({ company: 'x' })).status, 400);
    assert.equal((await put({ invoiceFooter: 'a'.repeat(501) })).status, 400);
    assert.equal((await put({ lowStockThreshold: -1 })).status, 400);
    assert.equal((await put({ lowStockThreshold: 2.5 })).status, 400);
    assert.equal((await put({ lowStockThreshold: '3' })).status, 400);
    assert.equal((await put({ company: { logoUrl: 'https://x.io/logo.png' } })).status, 200);
  });
  it('the low stock threshold drives the products page and the dashboard', async () => {
    const p = await seed.product(admin, { openingStock: 8 });
    const low = async () => (await api(admin).get(`/api/products/${p.id}`)).body.data.lowStock;
    assert.equal(await low(), false);
    assert.equal((await api(admin).put('/api/settings').send({ lowStockThreshold: 10 })).status, 200);
    assert.equal(await low(), true);
    assert.ok((await api(admin).get('/api/products?lowStock=true')).body.data.some((x) => x.id === p.id));
    assert.ok((await api(admin).get('/api/products/stats')).body.data.lowStock >= 1);
    assert.ok((await api(admin).get('/api/dashboard')).body.data.stats.productsInStock.lowStock >= 1);
    assert.equal((await api(admin).put('/api/settings').send({ lowStockThreshold: 5 })).status, 200);
    assert.equal(await low(), false);
  });
});
