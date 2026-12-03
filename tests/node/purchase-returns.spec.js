const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const Cashbox = require('../../src/modules/treasury/cashbox');
const AuditLog = require('../../src/shared/models/auditLog');
const ExcelJS = require('exceljs');

let admin, mgr, acc, whTok, whUser, sales, viewer, loc, ext, pk, pu, lp, receipt, w2;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  acc = (await makeUser('ACCOUNTANT')).token;
  const u = await makeUser('WAREHOUSE');
  whTok = u.token; whUser = u.user;
  sales = (await makeUser('SALES')).token;
  viewer = (await makeUser('VIEWER')).token;
  loc = await seed.supplier(admin, { type: 'LOCAL' });
  ext = await seed.supplier(admin);
  pk = await seed.product(admin, { currency: 'Kz', cost: 0, openingStock: 0, prices: { cash: 500, credit: 600, wholesale: 400 } });
  pu = await seed.product(admin, { openingStock: 0, cost: 0 });
  w2 = (await api(admin).post('/api/warehouses').send({ name: 'PR Luanda' })).body.data;

  // We bought 10 pk for 100 Kz each from the local supplier: 1000 Kz owed, 10 in stock.
  const a = await api(acc).post('/api/purchases/local').send({ supplierId: loc.id, items: [{ productId: pk.id, quantity: 10, unitCost: 100 }] });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  lp = a.body.data;

  // A container of 5 pu at 10 USD each, received: 50 USD owed, 5 in stock.
  const c = await api(admin).post('/api/containers').send({ supplierId: ext.id, items: [{ productId: pu.id, quantity: 5, unitCost: 10 }] });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const r = await api(admin).post(`/api/containers/${c.body.data.id}/receive`).send({});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  receipt = (await api(admin).get(`/api/containers/${c.body.data.id}`)).body.data.receipts[0];
});
after(disconnect);

const stockOf = async (p) => (await seed.getProduct(admin, p.id)).stock;
const owed = async (s) => { const x = await seed.getSupplier(admin, s.id); return { usd: x.balanceUsd, kz: x.balanceKz }; };
const credit = async (s) => { const x = await seed.getSupplier(admin, s.id); return { usd: x.creditUsd, kz: x.creditKz }; };
const ret = (token, body) => api(token).post('/api/purchase-returns').send(body);
const bin = (res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); };
const get = (t, url) => api(t).get(url).buffer(true).parse(bin);

describe('purchase returns: roles and the source document', () => {
  it('login and roles', async () => {
    assert.equal((await api().get('/api/purchase-returns')).status, 401);
    assert.equal((await api(sales).get('/api/purchase-returns')).status, 403);
    assert.equal((await api(viewer).get('/api/purchase-returns')).status, 200);
    assert.equal((await ret(sales, { sourceId: lp.id, items: [{ productId: pk.id, quantity: 1 }] })).status, 403);
    assert.equal((await ret(viewer, { sourceId: lp.id, items: [{ productId: pk.id, quantity: 1 }] })).status, 403);
    assert.equal((await api(viewer).get('/api/purchase-returns/sources')).status, 200);
  });
  it('lists what was received and what is left to return', async () => {
    const list = (await api(admin).get('/api/purchase-returns/sources')).body.data;
    assert.ok(list.some((s) => s.id === lp.id), 'the local purchase is offered');
    assert.ok(list.some((s) => s.id === receipt.id), 'the container receipt is offered');
    assert.ok(!list.some((s) => s.type === 'CONTAINER_ORDER'), 'an order that was not received is not offered');
    const l = (await api(admin).get(`/api/purchase-returns/sources/${lp.id}`)).body.data;
    assert.equal(l.source.currency, 'Kz');
    assert.equal(l.lines.length, 1);
    assert.equal(l.lines[0].remainingQuantity, 10);
    assert.equal(l.lines[0].unitCost, 100);
    const c = (await api(admin).get(`/api/purchase-returns/sources/${receipt.id}`)).body.data;
    assert.equal(c.source.currency, 'USD');
    assert.equal(c.lines[0].remainingQuantity, 5);
    assert.equal(c.lines[0].unitCost, 10);
  });
  it('refuses what cannot be returned', async () => {
    assert.equal((await ret(admin, { sourceId: lp.id, items: [] })).status, 400);
    assert.equal((await ret(admin, { sourceId: 'bad', items: [{ productId: pk.id, quantity: 1 }] })).status, 400);
    assert.equal((await ret(admin, { sourceId: '64b000000000000000000000', items: [{ productId: pk.id, quantity: 1 }] })).status, 404);
    assert.equal((await ret(admin, { sourceId: lp.id, items: [{ productId: pu.id, quantity: 1 }] })).status, 400, 'a product that is not on the document');
    assert.equal((await ret(admin, { sourceId: lp.id, items: [{ productId: pk.id, quantity: 0 }] })).status, 400);
    assert.equal((await ret(admin, { sourceId: lp.id, items: [{ productId: pk.id, quantity: 1 }, { productId: pk.id, quantity: 2 }] })).status, 400, 'the same product twice');
    assert.equal((await ret(admin, { sourceId: lp.id, items: [{ productId: pk.id, quantity: 11 }] })).status, 400, 'more than was received');
    assert.equal(await stockOf(pk), 10);
    assert.deepEqual(await owed(loc), { usd: 0, kz: 1000 });
  });
});

describe('purchase returns: local purchase (Kz)', () => {
  let doc;
  it('posting takes stock out at cost and takes the same amount off what we owe', async () => {
    const r = await ret(acc, { sourceId: lp.id, items: [{ productId: pk.id, quantity: 3 }], reason: 'broken units' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    doc = r.body.data;
    assert.match(doc.number, /^PR-/);
    assert.equal(doc.status, 'POSTED');
    assert.equal(doc.currency, 'Kz');
    assert.deepEqual(doc.total, { usd: 0, kz: 300 });
    assert.equal(doc.lines[0].quantity, 3);
    assert.equal(doc.lines[0].unitCost, 100);
    assert.equal(await stockOf(pk), 7);
    assert.deepEqual(await owed(loc), { usd: 0, kz: 700 });
    assert.deepEqual(await credit(loc), { usd: 0, kz: 0 });
    const audit = await AuditLog.findOne({ entityType: 'PurchaseReturn', entityNumber: doc.number }).lean();
    assert.ok(audit, 'the return is in the audit log');
    assert.equal(audit.action, 'CREATE');
    const l = (await api(admin).get(`/api/purchase-returns/sources/${lp.id}`)).body.data;
    assert.equal(l.lines[0].returnedQuantity, 3);
    assert.equal(l.lines[0].remainingQuantity, 7);
  });
  it('a second return can only use what is left', async () => {
    assert.equal((await ret(admin, { sourceId: lp.id, items: [{ productId: pk.id, quantity: 8 }] })).status, 400);
    assert.equal(await stockOf(pk), 7);
  });
  it('cancelling puts the goods and the debt back, once', async () => {
    const r = await api(acc).post(`/api/purchase-returns/${doc.id}/cancel`).send({ reason: 'supplier took them back by mistake' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.status, 'CANCELLED');
    assert.equal(await stockOf(pk), 10);
    assert.deepEqual(await owed(loc), { usd: 0, kz: 1000 });
    assert.equal((await api(acc).post(`/api/purchase-returns/${doc.id}/cancel`).send({})).status, 400);
    assert.equal(await stockOf(pk), 10);
    const l = (await api(admin).get(`/api/purchase-returns/sources/${lp.id}`)).body.data;
    assert.equal(l.lines[0].remainingQuantity, 10, 'a cancelled return gives the quantity back');
  });
  it('returning more than we owe leaves the rest as supplier credit, and cancelling undoes it exactly', async () => {
    const box = await Cashbox.create({ name: 'PR Kz box', currency: 'Kz', balance: 5000 });
    const pay = await api(acc).post('/api/supplier-payments').send({ supplierId: loc.id, cashboxId: String(box._id), amount: 900 });
    assert.equal(pay.status, 201, JSON.stringify(pay.body));
    assert.deepEqual(await owed(loc), { usd: 0, kz: 100 });
    const r = await ret(admin, { sourceId: lp.id, items: [{ productId: pk.id, quantity: 3 }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.supplierEffect.payableReduction, 100);
    assert.equal(r.body.data.supplierEffect.creditCreated, 200);
    assert.deepEqual(await owed(loc), { usd: 0, kz: 0 });
    assert.deepEqual(await credit(loc), { usd: 0, kz: 200 });
    const c = await api(admin).post(`/api/purchase-returns/${r.body.data.id}/cancel`).send({});
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.deepEqual(await owed(loc), { usd: 0, kz: 100 });
    assert.deepEqual(await credit(loc), { usd: 0, kz: 0 });
    assert.equal(await stockOf(pk), 10);
  });
});

describe('purchase returns: received container (USD)', () => {
  it('returns at the landed cost in USD and never touches Kz', async () => {
    const before = await owed(loc);
    const r = await ret(mgr, { sourceId: receipt.id, items: [{ productId: pu.id, quantity: 2 }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const doc = r.body.data;
    assert.equal(doc.currency, 'USD');
    assert.deepEqual(doc.total, { usd: 20, kz: 0 });
    assert.equal(doc.lines[0].currency, 'USD');
    assert.equal(doc.lines[0].unitCost, 10);
    assert.equal(await stockOf(pu), 3);
    assert.deepEqual(await owed(ext), { usd: 30, kz: 0 });
    assert.deepEqual(await owed(loc), before, 'the other supplier is untouched');
    const c = await api(admin).post(`/api/purchase-returns/${doc.id}/cancel`).send({});
    assert.equal(c.status, 200);
    assert.equal(await stockOf(pu), 5);
    assert.deepEqual(await owed(ext), { usd: 50, kz: 0 });
  });
});

describe('purchase returns: drafts and warehouses', () => {
  it('a draft has no number and no effect until it is posted', async () => {
    const d = await api(acc).post('/api/purchase-returns/drafts').send({ sourceId: lp.id, items: [{ productId: pk.id, quantity: 2 }] });
    assert.equal(d.status, 201, JSON.stringify(d.body));
    assert.equal(d.body.data.number, undefined);
    assert.equal(await stockOf(pk), 10);
    assert.deepEqual(await owed(loc), { usd: 0, kz: 100 });
    assert.equal((await ret(admin, { sourceId: lp.id, items: [{ productId: pk.id, quantity: 1 }] })).status, 201);
    const posted = await api(acc).post(`/api/purchase-returns/drafts/${d.body.data.id}/post`).send({});
    assert.equal(posted.status, 201, JSON.stringify(posted.body));
    assert.match(posted.body.data.number, /^PR-/);
    assert.equal(await stockOf(pk), 7);
    const bad = await api(acc).post('/api/purchase-returns/drafts').send({ sourceId: lp.id, items: [{ productId: pk.id, quantity: 99 }] });
    assert.equal(bad.status, 400);
  });
  it('a warehouse blocked for the user gives 403', async () => {
    const c = await api(admin).post('/api/containers').send({ supplierId: ext.id, items: [{ productId: pu.id, quantity: 2, unitCost: 10 }] });
    const r = await api(admin).post(`/api/containers/${c.body.data.id}/receive`).send({ warehouseId: w2.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const rec = (await api(admin).get(`/api/containers/${c.body.data.id}`)).body.data.receipts[0];
    const patch = await api(admin).patch(`/api/users/${whUser._id}`).send({ blockedWarehouseIds: [w2.id] });
    assert.equal(patch.status, 200, JSON.stringify(patch.body));
    const body = { sourceId: rec.id, warehouseId: w2.id, items: [{ productId: pu.id, quantity: 1 }] };
    assert.equal((await ret(whTok, body)).status, 403);
    assert.equal((await api(admin).post('/api/purchase-returns').send(body)).status, 201, 'a super admin is never blocked');
  });
});

describe('purchase returns: printable document and supplier statement', () => {
  it('PDF and Excel, English and Arabic; bad id 400, unknown 404, no login 401', async () => {
    const r = await ret(admin, { sourceId: receipt.id, items: [{ productId: pu.id, quantity: 1 }], reason: 'damaged on arrival' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const d = r.body.data;
    assert.equal((await api().get(`/api/purchase-returns/${d.id}/export`)).status, 401);
    assert.equal((await api(admin).get('/api/purchase-returns/bad/export')).status, 400);
    assert.equal((await api(admin).get('/api/purchase-returns/64b000000000000000000000/export')).status, 404);
    for (const lang of ['en', 'ar']) {
      const pdf = await get(admin, `/api/purchase-returns/${d.id}/export?lang=${lang}`);
      assert.equal(pdf.status, 200, `pdf ${lang}`);
      assert.equal(pdf.body.slice(0, 5).toString(), '%PDF-');
      assert.match(pdf.headers['content-disposition'], /filename="PurchaseReturn-/);
    }
    const x = await get(admin, `/api/purchase-returns/${d.id}/export?format=xlsx&lang=ar`);
    assert.equal(x.status, 200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.body);
    assert.equal(wb.worksheets[0].views[0].rightToLeft, true);
    // the read rules of the document itself: a salesperson may not read it
    assert.equal((await api(sales).get(`/api/purchase-returns/${d.id}/export`)).status, 403);
  });
  it('the supplier statement lists the return and still reconciles to the stored balance', async () => {
    const st = await api(admin).get(`/api/suppliers/${ext.id}/statement`);
    assert.equal(st.status, 200, JSON.stringify(st.body));
    const rows = st.body.data.filter((e) => e.entryType === 'PURCHASE_RETURN');
    assert.ok(rows.length >= 1, 'the return shows on the statement');
    assert.ok(rows.every((e) => e.effect <= 0), 'a return lowers what we owe');
    assert.deepEqual(st.body.reconciliation.difference, { usd: 0, kz: 0 }, 'the statement adds up to the stored balance');
    const only = await api(admin).get(`/api/suppliers/${ext.id}/statement?type=return`);
    assert.equal(only.status, 200);
    assert.ok(only.body.data.every((e) => e.entryType === 'PURCHASE_RETURN'));
  });
});
