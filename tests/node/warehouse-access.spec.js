const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin, wh, whUser, prod, w2, w3, def;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  const u = await makeUser('WAREHOUSE');
  wh = u.token; whUser = u.user;
  prod = await seed.product(admin, { openingStock: 10, cost: 5 });
  w2 = (await api(admin).post('/api/warehouses').send({ name: 'WA Luanda' })).body.data;
  w3 = (await api(admin).post('/api/warehouses').send({ name: 'WA Benguela' })).body.data;
  def = (await api(admin).get('/api/warehouses')).body.data.find((x) => x.isDefault);
});
after(disconnect);

describe('per-user warehouse access', () => {
  it('only a super admin sets it; ids are validated; it shows on the user', async () => {
    assert.equal((await api(wh).patch(`/api/users/${whUser._id}`).send({ blockedWarehouseIds: [w2.id] })).status, 403);
    assert.equal((await api(admin).patch(`/api/users/${whUser._id}`).send({ blockedWarehouseIds: 'x' })).status, 400);
    assert.equal((await api(admin).patch(`/api/users/${whUser._id}`).send({ blockedWarehouseIds: ['64b000000000000000000000'] })).status, 400);
    const r = await api(admin).patch(`/api/users/${whUser._id}`).send({ blockedWarehouseIds: [w2.id] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.data.blockedWarehouseIds, [w2.id]);
  });
  it('a blocked warehouse is hidden in the list and 403 everywhere else', async () => {
    const list = (await api(wh).get('/api/warehouses')).body.data;
    assert.ok(!list.some((x) => x.id === w2.id));
    assert.ok(list.some((x) => x.id === w3.id));
    assert.equal((await api(wh).get(`/api/warehouses/${w2.id}`)).status, 403);
    assert.equal((await api(wh).get(`/api/warehouses/${w2.id}/stock`)).status, 403);
    assert.equal((await api(wh).get(`/api/warehouses/${w2.id}/movements`)).status, 403);
    assert.equal((await api(wh).put(`/api/warehouses/${w2.id}`).send({ notes: 'x' })).status, 403);
    assert.equal((await api(wh).get(`/api/warehouses/${w3.id}`)).status, 200);
    assert.equal((await api(admin).get(`/api/warehouses/${w2.id}`)).status, 200, 'super admin is never blocked');
  });
  it('transfers touching a blocked warehouse are refused for that user', async () => {
    const body = { toWarehouseId: w2.id, items: [{ productId: prod.id, quantity: 2 }] };
    assert.equal((await api(wh).post('/api/warehouse-transfers').send(body)).status, 403);
    const t = (await api(admin).post('/api/warehouse-transfers').send(body)).body.data;
    assert.equal((await api(wh).get(`/api/warehouse-transfers/${t.id}`)).status, 403);
    assert.equal((await api(wh).post(`/api/warehouse-transfers/${t.id}/receive`).send({})).status, 403);
    assert.equal((await api(wh).post(`/api/warehouse-transfers/${t.id}/cancel`).send({})).status, 403);
    assert.ok(!(await api(wh).get('/api/warehouse-transfers')).body.data.some((x) => x.id === t.id));
    assert.equal((await api(admin).post(`/api/warehouse-transfers/${t.id}/receive`).send({})).status, 200);
  });
  it('blocking the main warehouse works too, and clearing the list lifts it', async () => {
    await api(admin).patch(`/api/users/${whUser._id}`).send({ blockedWarehouseIds: [def.id] });
    assert.equal((await api(wh).post('/api/warehouse-transfers').send({ toWarehouseId: w3.id, items: [{ productId: prod.id, quantity: 1 }] })).status, 403, 'null source is the main warehouse');
    assert.equal((await api(wh).get(`/api/warehouses/${def.id}`)).status, 403);
    await api(admin).patch(`/api/users/${whUser._id}`).send({ blockedWarehouseIds: [] });
    assert.equal((await api(wh).get(`/api/warehouses/${def.id}`)).status, 200);
  });
});
