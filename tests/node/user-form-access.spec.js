const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');

let admin, w2, w3;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  w2 = (await api(admin).post('/api/warehouses').send({ name: 'UF Luanda' })).body.data;
  w3 = (await api(admin).post('/api/warehouses').send({ name: 'UF Benguela' })).body.data;
});
after(disconnect);

const newUser = (extra = {}) => api(admin).post('/api/users').send({
  fullName: 'UF Person', email: `uf${Math.random().toString(36).slice(2, 8)}@example.com`,
  username: `uf${Math.random().toString(36).slice(2, 8)}`, generateTemporaryPassword: true, ...extra,
});

describe('user form', () => {
  it('saves the phone and can start a user inactive', async () => {
    const r = await newUser({ phone: '+244 900 111 222', isActive: false });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.phone, '+244 900 111 222');
    assert.equal(r.body.data.isActive, false);
    assert.equal(r.body.data.status, 'SUSPENDED');
  });

  it('takes the allowed warehouses and shows them back on the user', async () => {
    const r = await newUser({ warehouseIds: [w2.id] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const got = (await api(admin).get(`/api/users/${r.body.data.id}`)).body.data;
    assert.ok(got.warehouseIds.includes(w2.id), 'the allowed warehouse is listed');
    assert.ok(!got.warehouseIds.includes(w3.id), 'the other one is not');
    assert.ok(got.blockedWarehouseIds.includes(w3.id), 'stored as the blocked one');
  });

  it('refuses an unknown warehouse', async () => {
    const r = await newUser({ warehouseIds: ['64b7f0a0a0a0a0a0a0a0a0a0'] });
    assert.equal(r.status, 400);
  });

  it('edits the warehouse access from the edit form', async () => {
    const made = await newUser({ warehouseIds: [w2.id] });
    const r = await api(admin).patch(`/api/users/${made.body.data.id}`).send({ warehouseIds: [w2.id, w3.id], phone: '0900' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const got = (await api(admin).get(`/api/users/${made.body.data.id}`)).body.data;
    assert.ok(got.warehouseIds.includes(w3.id));
    assert.equal(got.phone, '0900');
  });
});
