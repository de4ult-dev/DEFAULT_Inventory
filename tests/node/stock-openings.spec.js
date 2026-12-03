const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin, mgr, wh, sales, viewer, whUser, p1, p2, w2, def;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  ({ token: wh, user: whUser } = await makeUser('WAREHOUSE'));
  sales = (await makeUser('SALES')).token;
  viewer = (await makeUser('VIEWER')).token;
  p1 = await seed.product(admin, { openingStock: 0, cost: 0 });
  p2 = await seed.product(admin, { openingStock: 0, cost: 0, currency: 'Kz' });
  w2 = (await api(admin).post('/api/warehouses').send({ name: 'OS Store' })).body.data;
  def = (await api(admin).get('/api/warehouses')).body.data.find((x) => x.isDefault);
});
after(disconnect);

const inW = async (w, p) => {
  const r = (await api(admin).get(`/api/warehouses/${w.id}/stock`)).body.data.find((i) => i.productId === p.id);
  return r ? r.available : 0;
};
const total = async (p) => (await seed.getProduct(admin, p.id)).stock;
const doc = (over = {}) => ({ warehouseId: w2.id, items: [{ productId: p1.id, quantity: 5, unitCost: 7 }], notes: 'start', ...over });

describe('stock opening document', () => {
  let posted;
  it('roles and validation', async () => {
    assert.equal((await api().get('/api/stock-openings')).status, 401);
    assert.equal((await api(sales).post('/api/stock-openings').send(doc())).status, 403);
    assert.equal((await api(viewer).post('/api/stock-openings').send(doc())).status, 403);
    assert.equal((await api(viewer).get('/api/stock-openings')).status, 200);
    assert.equal((await api(wh).post('/api/stock-openings').send({ items: [] })).status, 400);
    assert.equal((await api(wh).post('/api/stock-openings').send(doc({ items: [{ productId: 'x', quantity: 1, unitCost: 1 }] }))).status, 400);
    assert.equal((await api(wh).post('/api/stock-openings').send(doc({ items: [{ productId: p1.id, quantity: 0, unitCost: 1 }] }))).status, 400);
    assert.equal((await api(wh).post('/api/stock-openings').send(doc({ items: [{ productId: p1.id, quantity: 1 }] }))).status, 400);
    assert.equal((await api(wh).post('/api/stock-openings').send(doc({ items: [{ productId: p1.id, quantity: 1, unitCost: -1 }] }))).status, 400);
    assert.equal((await api(wh).post('/api/stock-openings').send(doc({ items: [{ productId: p1.id, quantity: 1, unitCost: 1 }, { productId: p1.id, quantity: 1, unitCost: 1 }] }))).status, 400);
    assert.equal((await api(wh).post('/api/stock-openings').send(doc({ warehouseId: '64b000000000000000000000' }))).status, 404);
    assert.equal((await api(wh).post('/api/stock-openings').send(doc({ warehouseId: 'x' }))).status, 400);
    assert.equal((await api(wh).post('/api/stock-openings').send(doc({ status: 'DONE' }))).status, 400);
    assert.equal(await total(p1), 0);
  });
  it('posting puts the goods into the chosen warehouse and takes a number', async () => {
    const r = await api(wh).post('/api/stock-openings').send(doc());
    assert.equal(r.status, 201, JSON.stringify(r.body));
    posted = r.body.data;
    assert.equal(posted.status, 'POSTED');
    assert.match(posted.number, /^OS-/);
    assert.equal(posted.warehouseId, w2.id);
    assert.equal(await inW(w2, p1), 5);
    assert.equal(await inW(def, p1), 0);
    assert.equal(await total(p1), 5);
  });
  it('no warehouse = main warehouse', async () => {
    const r = await api(wh).post('/api/stock-openings').send(doc({ warehouseId: undefined, items: [{ productId: p2.id, quantity: 3, unitCost: 100 }] }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.warehouseId, null);
    assert.equal(r.body.data.items[0].currency, 'Kz');
    assert.equal(await inW(def, p2), 3);
  });
  it('a draft has no number and no stock effect until it is posted', async () => {
    const d = await api(wh).post('/api/stock-openings').send(doc({ status: 'DRAFT' }));
    assert.equal(d.status, 201, JSON.stringify(d.body));
    assert.equal(d.body.data.status, 'DRAFT');
    assert.equal(d.body.data.number, null);
    assert.equal(await inW(w2, p1), 5);
    const u = await api(wh).put(`/api/stock-openings/${d.body.data.id}`).send(doc({ items: [{ productId: p1.id, quantity: 2, unitCost: 8 }] }));
    assert.equal(u.status, 200, JSON.stringify(u.body));
    assert.equal(u.body.data.items[0].quantity, 2);
    const p = await api(wh).post(`/api/stock-openings/${d.body.data.id}/post`).send({});
    assert.equal(p.status, 201, JSON.stringify(p.body));
    assert.match(p.body.data.number, /^OS-/);
    assert.equal(await inW(w2, p1), 7);
    assert.equal((await api(wh).post(`/api/stock-openings/${d.body.data.id}/post`).send({})).status, 409);
    assert.equal((await api(wh).put(`/api/stock-openings/${d.body.data.id}`).send(doc())).status, 409);
  });
  it('a draft can be discarded; a posted document cannot', async () => {
    const d = await api(wh).post('/api/stock-openings').send(doc({ status: 'DRAFT' }));
    const x = await api(wh).post(`/api/stock-openings/${d.body.data.id}/discard`).send({});
    assert.equal(x.status, 200, JSON.stringify(x.body));
    assert.equal(x.body.data.status, 'CANCELLED');
    assert.equal((await api(wh).post(`/api/stock-openings/${posted.id}/discard`).send({})).status, 409);
  });
  it('cancel: only SUPER_ADMIN and MANAGER, takes the goods out again', async () => {
    assert.equal((await api(wh).post(`/api/stock-openings/${posted.id}/cancel`).send({})).status, 403);
    const w0 = await inW(w2, p1);
    const c = await api(mgr).post(`/api/stock-openings/${posted.id}/cancel`).send({ reason: 'wrong count' });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.equal(c.body.data.status, 'CANCELLED');
    assert.equal(await inW(w2, p1), w0 - 5);
    assert.equal((await api(mgr).post(`/api/stock-openings/${posted.id}/cancel`).send({})).status, 400);
  });
  it('cancel is refused when the goods were already sold', async () => {
    const r = await api(admin).post('/api/stock-openings').send(doc({ warehouseId: undefined, items: [{ productId: p1.id, quantity: 4, unitCost: 7 }] }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const cust = await seed.customer(admin);
    const inv = await api(admin).post('/api/invoices').send({ customerId: cust.id, type: 'CREDIT', items: [{ productId: p1.id, quantity: 3 }] });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    const m0 = await inW(def, p1);
    const c = await api(admin).post(`/api/stock-openings/${r.body.data.id}/cancel`).send({});
    assert.equal(c.status, 400, JSON.stringify(c.body));
    assert.equal(await inW(def, p1), m0);
    assert.equal((await api(admin).get(`/api/stock-openings/${r.body.data.id}`)).body.data.status, 'POSTED');
  });
  it('a blocked warehouse gives 403 and is hidden in the list', async () => {
    const d = await api(admin).post('/api/stock-openings').send(doc({ status: 'DRAFT' }));
    assert.equal(d.status, 201, JSON.stringify(d.body));
    assert.equal((await api(admin).patch(`/api/users/${whUser._id}`).send({ blockedWarehouseIds: [w2.id] })).status, 200);
    assert.equal((await api(wh).post('/api/stock-openings').send(doc())).status, 403);
    assert.equal((await api(wh).get(`/api/stock-openings/${d.body.data.id}`)).status, 403);
    assert.equal((await api(wh).post(`/api/stock-openings/${d.body.data.id}/post`).send({})).status, 403);
    const list = (await api(wh).get('/api/stock-openings')).body.data;
    assert.equal(list.some((x) => x.warehouseId === w2.id), false);
    assert.equal((await api(admin).get(`/api/stock-openings/${d.body.data.id}`)).status, 200, 'super admin is never blocked');
  });
});
