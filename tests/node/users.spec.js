const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const User = require('../../src/modules/users/user');
const AuditLog = require('../../src/shared/models/auditLog');
const RefreshToken = require('../../src/modules/auth/refreshToken');
const { logAudit } = require('../../src/shared/services/audit.service');

let admin, adminUser, mgr, sales;
before(async () => {
  await connect();
  ({ token: admin, user: adminUser } = await makeUser('SUPER_ADMIN'));
  mgr = (await makeUser('MANAGER')).token;
  sales = (await makeUser('SALES')).token;
});
after(disconnect);

const good = (o = {}) => ({ fullName: 'Sara Ali', email: 'sara@x.com', username: 'Sara1', password: 'secret123', role: 'ACCOUNTANT', ...o });

describe('users: access', () => {
  it('who can read and who can change', async () => {
    assert.equal((await api().get('/api/users')).status, 401);
    assert.equal((await api(sales).get('/api/users')).status, 403);
    assert.equal((await api(mgr).get('/api/users')).status, 200);
    assert.equal((await api(mgr).get('/api/users/roles')).status, 200);
    assert.equal((await api(mgr).post('/api/users').send(good())).status, 403);
    assert.equal((await api(mgr).patch(`/api/users/${adminUser._id}`).send({ role: 'VIEWER' })).status, 403);
  });
});

describe('users: create, list, update', () => {
  let id;
  it('creates a user and never returns the password', async () => {
    const r = await api(admin).post('/api/users').send(good());
    assert.equal(r.status, 201);
    id = r.body.data.id;
    assert.equal(r.body.data.username, 'sara1');
    assert.equal(r.body.data.role, 'ACCOUNTANT');
    assert.equal(r.body.data.passwordHash, undefined);
    assert.ok(!JSON.stringify(r.body).includes('secret123'));
    const stored = await User.findById(id).select('+passwordHash');
    assert.notEqual(stored.passwordHash, 'secret123');
    assert.equal(await AuditLog.countDocuments({ entityType: 'User', entityId: id, action: 'CREATE' }), 1);
  });
  it('validates and rejects duplicates', async () => {
    assert.equal((await api(admin).post('/api/users').send(good({ username: 'other', email: 'o@x.com', password: '123' }))).status, 400);
    assert.equal((await api(admin).post('/api/users').send(good({ username: 'o2', email: 'bad' }))).status, 400);
    assert.equal((await api(admin).post('/api/users').send(good({ username: 'o3', email: 'o3@x.com', role: 'BOSS' }))).status, 400);
    assert.equal((await api(admin).post('/api/users').send(good({ username: 'o4', email: 'o4@x.com', permissions: 'x' }))).status, 400);
    assert.equal((await api(admin).post('/api/users').send(good({ email: 'new@x.com' }))).status, 409);
    assert.equal((await api(admin).post('/api/users').send(good({ username: 'new2' }))).status, 409);
  });
  it('lists with filters and gets one', async () => {
    const r = await api(admin).get('/api/users?q=sara&role=accountant&active=true');
    assert.equal(r.body.count, 1);
    assert.equal((await api(admin).get('/api/users?role=nope')).status, 400);
    assert.equal((await api(admin).get(`/api/users/${id}`)).body.data.email, 'sara@x.com');
    assert.equal((await api(admin).get('/api/users/zzz')).status, 400);
    assert.equal((await api(admin).get('/api/users/507f1f77bcf86cd799439011')).status, 404);
    const roles = await api(admin).get('/api/users/roles');
    assert.equal(roles.body.data.length, 6);
  });
  it('edits role and permissions, audited with before and after', async () => {
    const r = await api(admin).patch(`/api/users/${id}`).send({ role: 'manager', permissions: ['x.read', ' x.read ', 'y'] });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.role, 'MANAGER');
    assert.deepEqual(r.body.data.permissions, ['x.read', 'y']);
    const log = await AuditLog.findOne({ entityType: 'User', entityId: id, action: 'UPDATE' });
    assert.equal(log.before.role, 'ACCOUNTANT');
    assert.equal(log.after.role, 'MANAGER');
    assert.ok(!JSON.stringify(log.toObject()).includes('passwordHash'));
  });
  it('deactivating blocks the token and revokes sessions', async () => {
    const t = await makeUser('SALES');
    await RefreshToken.create({ userId: t.user._id, tokenHash: 'h' + Date.now(), expiresAt: new Date(Date.now() + 1e7) });
    assert.equal((await api(t.token).get('/api/auth/me')).status, 200);
    assert.equal((await api(admin).patch(`/api/users/${t.user._id}`).send({ isActive: 'no' })).status, 400);
    assert.equal((await api(admin).patch(`/api/users/${t.user._id}`).send({ isActive: false })).status, 200);
    assert.equal((await api(t.token).get('/api/auth/me')).status, 401);
    assert.equal(await RefreshToken.countDocuments({ userId: t.user._id, revokedAt: null }), 0);
    assert.equal((await api(admin).patch(`/api/users/${t.user._id}`).send({ isActive: true })).status, 200);
  });
  it('admin sets a new password', async () => {
    assert.equal((await api(admin).post(`/api/users/${id}/reset-password`).send({ password: '12' })).status, 400);
    assert.equal((await api(admin).post(`/api/users/${id}/reset-password`).send({ password: 'brandnew1' })).status, 200);
    const l = await api().post('/api/auth/login').send({ username: 'sara1', password: 'brandnew1' });
    assert.equal(l.status, 200);
  });
});

describe('users: protecting the last super admin', () => {
  it('cannot demote or deactivate yourself', async () => {
    assert.equal((await api(admin).patch(`/api/users/${adminUser._id}`).send({ isActive: false })).status, 400);
    assert.equal((await api(admin).patch(`/api/users/${adminUser._id}`).send({ role: 'MANAGER' })).status, 400);
  });
  it('an admin can be demoted by another admin, never by themselves', async () => {
    await User.updateMany({ role: 'SUPER_ADMIN', _id: { $ne: adminUser._id } }, { $set: { isActive: false } });
    const other = await makeUser('SUPER_ADMIN');
    // two active admins now: demoting the other is fine
    assert.equal((await api(admin).patch(`/api/users/${other.user._id}`).send({ role: 'VIEWER' })).status, 200);
    // an inactive admin being edited does not matter
    const lone = await makeUser('SUPER_ADMIN');
    await User.updateOne({ _id: adminUser._id }, { $set: { isActive: true } });
    // the acting admin and `lone` are the only two; now demote lone, then lone-as-actor cannot demote the last one
    assert.equal((await api(lone.token).patch(`/api/users/${adminUser._id}`).send({ role: 'VIEWER' })).status, 200);
    assert.equal((await api(lone.token).patch(`/api/users/${lone.user._id}`).send({ role: 'VIEWER' })).status, 400);
  });
});

describe('audit log read', () => {
  let target;
  before(async () => {
    await User.updateOne({ _id: adminUser._id }, { $set: { role: 'SUPER_ADMIN', isActive: true } });
    target = (await makeUser('SALES')).user;
    await logAudit({ entityType: 'Invoice', entityId: target._id, entityNumber: 'INV-0001', action: 'CREATE', after: { total: 5 }, performedBy: adminUser._id });
    await logAudit({ entityType: 'Invoice', entityId: target._id, entityNumber: 'INV-0001', action: 'CANCEL', reason: 'mistake', performedBy: adminUser._id });
  });
  it('roles', async () => {
    assert.equal((await api().get('/api/audit-logs')).status, 401);
    assert.equal((await api(sales).get('/api/audit-logs')).status, 403);
    assert.equal((await api(mgr).get('/api/audit-logs')).status, 200);
  });
  it('filters, newest first, names the person', async () => {
    const r = await api(admin).get(`/api/audit-logs?entityType=Invoice&entityId=${target._id}`);
    assert.equal(r.body.total, 2);
    assert.equal(r.body.data[0].action, 'CANCEL');
    assert.equal(r.body.data[0].reason, 'mistake');
    assert.equal(r.body.data[0].performedByName, adminUser.fullName);
    assert.equal((await api(admin).get('/api/audit-logs?action=cancel&q=inv-00')).body.total, 1);
    assert.equal((await api(admin).get(`/api/audit-logs?performedBy=${adminUser._id}&limit=1`)).body.count, 1);
    const today = new Date().toISOString().slice(0, 10);
    assert.ok((await api(admin).get(`/api/audit-logs?from=${today}&to=${today}`)).body.total >= 2);
    assert.equal((await api(admin).get('/api/audit-logs?to=2000-01-01')).body.total, 0);
  });
  it('bad input and meta', async () => {
    assert.equal((await api(admin).get('/api/audit-logs?action=nope')).status, 400);
    assert.equal((await api(admin).get('/api/audit-logs?entityId=x')).status, 400);
    assert.equal((await api(admin).get('/api/audit-logs?from=bad')).status, 400);
    const m = await api(admin).get('/api/audit-logs/meta');
    assert.ok(m.body.data.entityTypes.includes('Invoice'));
    assert.ok(m.body.data.actions.includes('CANCEL'));
  });
});
