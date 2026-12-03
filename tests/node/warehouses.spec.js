const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const { receiveStock, deductStock, reclassifyDamagedStock } = require('../../src/modules/inventory/inventory.service');
const StockMove = require('../../src/modules/inventory/stockMove');

let admin, mgr, wh, sales, viewer, prod, w2, w3;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  wh = (await makeUser('WAREHOUSE')).token;
  sales = (await makeUser('SALES')).token;
  viewer = (await makeUser('VIEWER')).token;
  prod = await seed.product(admin, { openingStock: 10, cost: 5 });
});
after(disconnect);

const prodNow = async () => seed.getProduct(admin, prod.id);
const total = async () => ({ available: (await prodNow()).stock, damaged: (await prodNow()).damaged });
const wstock = async (w) => (await api(admin).get(`/api/warehouses/${w.id}/stock`)).body;

describe('warehouses: entity', () => {
  it('list creates the main warehouse on first use; login required', async () => {
    assert.equal((await api().get('/api/warehouses')).status, 401);
    const r = await api(viewer).get('/api/warehouses');
    assert.equal(r.status, 200);
    assert.equal(r.body.data[0].isDefault, true);
    assert.equal(r.body.data[0].name, 'Main Warehouse');
    assert.match(r.body.data[0].code, /^WH-/);
    assert.equal(r.body.data[0].stock.available, 10);
  });
  it('create, validate, rename, who may', async () => {
    assert.equal((await api(sales).post('/api/warehouses').send({ name: 'X' })).status, 403);
    assert.equal((await api(wh).post('/api/warehouses').send({ name: '  ' })).status, 400);
    const r = await api(wh).post('/api/warehouses').send({ name: 'Luanda Store', location: 'Luanda' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    w2 = r.body.data;
    assert.match(w2.code, /^WH-/);
    assert.equal(w2.isDefault, false);
    assert.equal((await api(wh).post('/api/warehouses').send({ name: 'luanda store' })).status, 400);
    w3 = (await api(mgr).post('/api/warehouses').send({ name: 'Benguela' })).body.data;
    assert.equal((await api(wh).put(`/api/warehouses/${w3.id}`).send({ name: 'Luanda Store' })).status, 400);
    assert.equal((await api(wh).put(`/api/warehouses/${w3.id}`).send({ name: 'Benguela North', notes: 'n' })).body.data.name, 'Benguela North');
    assert.equal((await api(viewer).get(`/api/warehouses/${w3.id}`)).body.data.location, '');
    assert.equal((await api(viewer).get('/api/warehouses/x')).status, 400);
    assert.equal((await api(viewer).get('/api/warehouses/64b000000000000000000000')).status, 404);
  });
});

describe('warehouses: stock per warehouse, product total is the sum', () => {
  it('receiving into a warehouse raises the total and that warehouse only', async () => {
    await receiveStock({ productId: prod.id, quantity: 6, unitCost: 5, currency: prod.currency, warehouseId: w2.id, referenceType: 'ADJUSTMENT', referenceNumber: 'T1' });
    assert.equal((await total()).available, 16);
    assert.equal((await wstock(w2)).data[0].available, 6);
    const def = (await api(admin).get('/api/warehouses')).body.data.find((x) => x.isDefault);
    assert.equal((await wstock(def)).data.find((i) => i.productId === prod.id).available, 10);
  });
  it('the main warehouse cannot sell what another warehouse holds', async () => {
    await assert.rejects(deductStock({ productId: prod.id, quantity: 11, currency: prod.currency }), /main warehouse|Insufficient/);
    await deductStock({ productId: prod.id, quantity: 10, currency: prod.currency });
    assert.equal((await total()).available, 6);
    await assert.rejects(deductStock({ productId: prod.id, quantity: 1, currency: prod.currency }), /Insufficient/);
    assert.equal((await wstock(w2)).data[0].available, 6);
  });
  it('a warehouse cannot go below zero; a deduct there only touches it', async () => {
    await assert.rejects(deductStock({ productId: prod.id, quantity: 7, currency: prod.currency, warehouseId: w2.id }), /Insufficient/);
    await deductStock({ productId: prod.id, quantity: 2, currency: prod.currency, warehouseId: w2.id });
    assert.equal((await wstock(w2)).data[0].available, 4);
    assert.equal((await total()).available, 4);
  });
  it('reclassify inside a warehouse; damaged stays in that warehouse', async () => {
    await reclassifyDamagedStock({ productId: prod.id, quantity: 1, direction: 'TO_DAMAGED', warehouseId: w2.id });
    const s = (await wstock(w2)).data[0];
    assert.equal(s.available, 3);
    assert.equal(s.damaged, 1);
    assert.equal((await total()).damaged, 1);
    assert.equal((await api(admin).get(`/api/warehouses/${w2.id}/stock?bucket=damaged`)).body.total, 1);
  });
  it('a switched-off or unknown warehouse is refused for stock', async () => {
    await assert.rejects(receiveStock({ productId: prod.id, quantity: 1, unitCost: 1, currency: prod.currency, warehouseId: '64b000000000000000000000' }), /not found/i);
    await assert.rejects(receiveStock({ productId: prod.id, quantity: 1, unitCost: 1, currency: prod.currency, warehouseId: 'bad' }), /Invalid warehouseId/);
  });
  it('movements per warehouse; main warehouse includes old moves with no warehouse', async () => {
    const m2 = await api(admin).get(`/api/warehouses/${w2.id}/movements`);
    assert.equal(m2.status, 200);
    assert.ok(m2.body.data.length >= 3);
    assert.ok(m2.body.data.every((m) => m.productId === prod.id));
    assert.equal((await api(admin).get(`/api/warehouses/${w2.id}/movements?direction=out`)).body.data.length, 2, 'the deduct and the reclassify out');
    const def = (await api(admin).get('/api/warehouses')).body.data.find((x) => x.isDefault);
    const md = await api(admin).get(`/api/warehouses/${def.id}/movements`);
    assert.ok(md.body.data.length >= 2);
    assert.ok(!md.body.data.some((m) => m.reference === 'T1'));
    assert.ok((await StockMove.countDocuments({ warehouseId: null })) >= 2);
  });
});

describe('warehouses: switching off', () => {
  it('a warehouse with stock cannot be switched off; main one never', async () => {
    assert.equal((await api(wh).patch(`/api/warehouses/${w2.id}/status`).send({ isActive: false })).status, 403);
    assert.equal((await api(mgr).patch(`/api/warehouses/${w2.id}/status`).send({ isActive: 'no' })).status, 400);
    assert.equal((await api(mgr).patch(`/api/warehouses/${w2.id}/status`).send({ isActive: false })).status, 409);
    const def = (await api(admin).get('/api/warehouses')).body.data.find((x) => x.isDefault);
    assert.equal((await api(mgr).patch(`/api/warehouses/${def.id}/status`).send({ isActive: false })).status, 400);
  });
  it('an empty warehouse can be switched off; then stock cannot go into it', async () => {
    const r = await api(mgr).patch(`/api/warehouses/${w3.id}/status`).send({ isActive: false });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.status, 'Inactive');
    await assert.rejects(receiveStock({ productId: prod.id, quantity: 1, unitCost: 1, currency: prod.currency, warehouseId: w3.id }), /switched off/);
    assert.equal((await api(admin).get('/api/warehouses?status=inactive')).body.total, 1);
    assert.equal((await api(mgr).patch(`/api/warehouses/${w3.id}/status`).send({ isActive: true })).body.data.isActive, true);
  });
});
