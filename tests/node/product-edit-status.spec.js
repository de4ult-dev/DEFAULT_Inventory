const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');

let admin, fresh, used;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  fresh = await seed.product(admin, { openingStock: 0, cost: 5, currency: 'USD' });
  used = await seed.product(admin, { openingStock: 10, cost: 5, currency: 'USD' });
});
after(disconnect);

const put = (id, body) => api(admin).put(`/api/products/${id}`).send(body);
const get = async (id) => (await api(admin).get(`/api/products/${id}`)).body.data;

describe('edit product form', () => {
  it('saves the status with the rest of the changes', async () => {
    const r = await put(fresh.id, { name: 'Edited product', status: 'Inactive' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.isActive, false);
    assert.equal(r.body.data.status, 'Inactive');
    assert.equal(r.body.data.name, 'Edited product');
    const back = await put(fresh.id, { status: 'Active' });
    assert.equal(back.body.data.isActive, true);
    const flag = await put(fresh.id, { isActive: false });
    assert.equal(flag.body.data.isActive, false, 'the boolean still works');
    assert.equal((await put(fresh.id, { status: 'sideways' })).status, 400);
  });

  it('changes the currency while the product has no movements', async () => {
    const r = await put(fresh.id, { currency: 'Kz' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.currency, 'Kz');
    assert.equal((await get(fresh.id)).currency, 'Kz');
  });

  it('refuses a currency change once stock has moved', async () => {
    const r = await put(used.id, { currency: 'Kz' });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.message, /cannot change/i);
    assert.equal((await get(used.id)).currency, 'USD', 'nothing moved');
  });

  it('rejects a currency that is not one of the two', async () => {
    assert.equal((await put(fresh.id, { currency: 'EUR' })).status, 400);
  });

  it('still refuses to delete a product with stock and offers deactivation', async () => {
    const r = await api(admin).delete(`/api/products/${used.id}`);
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.message, /Inactive/i);
  });
});
