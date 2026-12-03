const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin, mgr, wh1, wh2, whUser2, sales, prod, w2;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  wh1 = (await makeUser('WAREHOUSE')).token;
  ({ token: wh2, user: whUser2 } = await makeUser('WAREHOUSE'));
  sales = (await makeUser('SALES')).token;
  prod = await seed.product(admin, { openingStock: 20, cost: 5 });
  w2 = (await api(admin).post('/api/warehouses').send({ name: 'NT Store' })).body.data;
});
after(disconnect);

const mine = async (t, q = '') => (await api(t).get(`/api/notifications${q}`)).body;
const send = (t, body) => api(t).post('/api/warehouse-transfers').send(body);

describe('in-app notifications', () => {
  let t, firstId;
  it('needs login and starts empty', async () => {
    assert.equal((await api().get('/api/notifications')).status, 401);
    const r = await mine(sales);
    assert.equal(r.total, 0);
    assert.equal(r.unread, 0);
  });
  it('a transfer sent notifies warehouse staff, managers and admins, not the sender or sales', async () => {
    const r = await send(wh1, { toWarehouseId: w2.id, items: [{ productId: prod.id, quantity: 4 }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    t = r.body.data;
    const other = await mine(wh2);
    assert.equal(other.total, 1, JSON.stringify(other));
    assert.equal(other.data[0].type, 'TRANSFER_INCOMING');
    assert.equal(other.data[0].entityId, String(t.id));
    assert.equal(other.data[0].read, false);
    assert.equal((await mine(mgr)).unread, 1);
    assert.equal((await mine(admin)).unread, 1);
    assert.equal((await mine(wh1)).total, 0, 'not the sender');
    assert.equal((await mine(sales)).total, 0);
    firstId = other.data[0].id;
  });
  it('unread count, mark one read, mark all read; only your own', async () => {
    assert.equal((await api(wh2).get('/api/notifications/unread-count')).body.data.unread, 1);
    assert.equal((await api(mgr).post(`/api/notifications/${firstId}/read`)).status, 404, 'someone else\'s notification');
    assert.equal((await api(wh2).post('/api/notifications/x/read')).status, 400);
    const r = await api(wh2).post(`/api/notifications/${firstId}/read`);
    assert.equal(r.status, 200);
    assert.equal(r.body.data.read, true);
    assert.equal((await api(wh2).get('/api/notifications/unread-count')).body.data.unread, 0);
    assert.equal((await mine(wh2, '?unread=true')).total, 0);
    assert.equal((await api(mgr).post('/api/notifications/read-all')).body.data.updated, 1);
    assert.equal((await mine(mgr)).unread, 0);
    assert.equal((await mine(admin)).unread, 1, 'other users are untouched');
  });
  it('receiving short notifies managers and admins only', async () => {
    const r = await api(wh2).post(`/api/warehouse-transfers/${t.id}/receive`).send({ items: [{ productId: prod.id, receivedQuantity: 3 }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const m = await mine(mgr, '?type=TRANSFER_DIFFERENCE');
    assert.equal(m.total, 1, JSON.stringify(m));
    assert.equal(m.data[0].entityId, String(t.id));
    assert.equal((await mine(admin, '?type=TRANSFER_DIFFERENCE')).total, 1);
    assert.equal((await mine(wh1, '?type=TRANSFER_DIFFERENCE')).total, 0);
    assert.equal((await mine(wh2, '?type=TRANSFER_DIFFERENCE')).total, 0, 'not the one who received');
  });
  it('a user blocked from a warehouse is not notified about it', async () => {
    assert.equal((await api(admin).patch(`/api/users/${whUser2._id}`).send({ blockedWarehouseIds: [w2.id] })).status, 200);
    const before = (await mine(wh2)).total;
    const r = await send(wh1, { toWarehouseId: w2.id, items: [{ productId: prod.id, quantity: 1 }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal((await mine(wh2)).total, before);
    assert.equal((await mine(mgr, '?type=TRANSFER_INCOMING')).total, 2);
  });
});
