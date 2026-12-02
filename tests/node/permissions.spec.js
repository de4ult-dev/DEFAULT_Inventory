const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const User = require('../../src/modules/users/user');
const perms = require('../../src/shared/permissions');

let admin, mgr, controller, controllerUser, sales, salesUser;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  ({ token: controller, user: controllerUser } = await makeUser('CONTROLLER'));
  ({ token: sales, user: salesUser } = await makeUser('SALES'));
});
after(disconnect);

describe('permissions: model', () => {
  it('maps requests to a module and the level they need', () => {
    assert.deepEqual(perms.requirementFor({ originalUrl: '/api/invoices', method: 'GET' }), { module: 'sales', level: 'VIEW', posted: false });
    assert.deepEqual(perms.requirementFor({ originalUrl: '/api/invoices', method: 'POST' }), { module: 'sales', level: 'EDIT', posted: false });
    assert.deepEqual(perms.requirementFor({ originalUrl: '/api/invoices/x/cancel?a=1', method: 'POST' }), { module: 'sales', level: 'FULL', posted: true });
    assert.equal(perms.requirementFor({ originalUrl: '/api/auth/me', method: 'GET' }), null);
  });
  it('validates overrides', () => {
    assert.deepEqual(perms.cleanOverrides({ sales: 'view' }), { sales: 'VIEW' });
    assert.equal(perms.cleanOverrides({ nope: 'VIEW' }), null);
    assert.equal(perms.cleanOverrides({ sales: 'ALL' }), null);
    assert.equal(perms.cleanOverrides({ posted_documents: 'VIEW' }), null);
    assert.equal(perms.cleanOverrides([]), null);
  });
});

describe('permissions: Controller role', () => {
  it('reads reports and the dashboard, nothing else', async () => {
    assert.notEqual((await api(controller).get('/api/reports/sales')).status, 403);
    assert.equal((await api(controller).get('/api/dashboard/summary')).status !== 403, true);
    for (const url of ['/api/customers', '/api/invoices', '/api/cashboxes', '/api/expenses', '/api/users']) {
      assert.equal((await api(controller).get(url)).status, 403, url);
    }
    assert.equal((await api(controller).post('/api/chat').send({ message: 'hi' })).status, 403);
  });
  it('can be created and listed by a super admin, not by a manager', async () => {
    const body = { fullName: 'Ctl One', email: 'ctl@x.com', username: 'ctl1', password: 'secret123', role: 'CONTROLLER' };
    assert.equal((await api(mgr).post('/api/users').send(body)).status, 403);
    const r = await api(admin).post('/api/users').send(body);
    assert.equal(r.status, 201);
    assert.equal(r.body.data.role, 'CONTROLLER');
    assert.equal(r.body.data.effectivePermissions.reports, 'VIEW');
    assert.equal(r.body.data.effectivePermissions.customers, 'NONE');
  });
});

describe('permissions: per-user levels', () => {
  it('matrix is readable by super admin and manager only', async () => {
    const r = await api(mgr).get('/api/users/permissions/matrix');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data.levels, ['NONE', 'VIEW', 'EDIT', 'FULL']);
    assert.equal(r.body.data.roles.CONTROLLER.reports, 'VIEW');
    assert.equal(r.body.data.roles.SALES.customers, 'FULL');
    assert.equal((await api(sales).get('/api/users/permissions/matrix')).status, 403);
  });
  it('a lower level on a module is enforced right away and only narrows the role', async () => {
    assert.notEqual((await api(sales).post('/api/customers').send({})).status, 403);
    const r = await api(admin).patch(`/api/users/${salesUser._id}`).send({ modulePermissions: { customers: 'VIEW' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.effectivePermissions.customers, 'VIEW');
    assert.equal((await api(sales).get('/api/customers')).status, 200);
    assert.equal((await api(sales).post('/api/customers').send({})).status, 403);
    await api(admin).patch(`/api/users/${salesUser._id}`).send({ modulePermissions: { customers: 'NONE' } });
    assert.equal((await api(sales).get('/api/customers')).status, 403);
  });
  it('raising a level never gives more than the route allows', async () => {
    await api(admin).patch(`/api/users/${controllerUser._id}`).send({ modulePermissions: { users: 'FULL', customers: 'VIEW' } });
    assert.equal((await api(controller).get('/api/customers')).status, 200);
    assert.equal((await api(controller).post('/api/users').send({})).status, 403);
  });
  it('"edit or cancel posted documents" is a separate switch', async () => {
    await api(admin).patch(`/api/users/${salesUser._id}`).send({ modulePermissions: { posted_documents: 'NONE' } });
    const stored = await User.findById(salesUser._id);
    assert.equal(stored.modulePermissions.posted_documents, 'NONE');
    const r = await api(sales).post('/api/proformas/507f1f77bcf86cd799439011/cancel');
    assert.equal(r.status, 403);
    assert.match(r.body.message, /posted documents/);
  });
  it('rejects invalid overrides and ignores them for a super admin', async () => {
    assert.equal((await api(admin).patch(`/api/users/${salesUser._id}`).send({ modulePermissions: { sales: 'MAX' } })).status, 400);
    assert.equal((await api(admin).patch(`/api/users/${salesUser._id}`).send({ modulePermissions: 5 })).status, 400);
    assert.equal(perms.levelFor({ role: 'SUPER_ADMIN', modulePermissions: { sales: 'NONE' } }, 'sales'), 'FULL');
  });
});
