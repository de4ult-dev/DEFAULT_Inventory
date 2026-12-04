const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const User = require('../../src/modules/users/user');
const AuditLog = require('../../src/shared/models/auditLog');
const RefreshToken = require('../../src/modules/auth/refreshToken');

let admin, adminUser;
before(async () => {
  await connect();
  ({ token: admin, user: adminUser } = await makeUser('SUPER_ADMIN'));
});
after(disconnect);

const mk = (o = {}) => ({ fullName: 'Lina K', email: 'lina@x.com', username: 'lina', password: 'secret123', role: 'ACCOUNTANT', ...o });
const signIn = (username, password) => api().post('/api/auth/login').send({ username, password });

describe('sign-in lockout', () => {
  let id;
  it('locks after 5 wrong passwords, even for the right password afterwards', async () => {
    id = (await api(admin).post('/api/users').send(mk())).body.data.id;
    for (let i = 0; i < 4; i += 1) assert.equal((await signIn('lina', 'wrong-pass')).status, 401);
    assert.equal((await User.findById(id)).failedLoginAttempts, 4);
    assert.equal((await signIn('lina', 'wrong-pass')).status, 401);
    const locked = await signIn('lina', 'secret123');
    assert.equal(locked.status, 423);
    assert.equal(locked.body.code, 'ACCOUNT_LOCKED');
    const dto = (await api(admin).get(`/api/users/${id}`)).body.data;
    assert.equal(dto.status, 'LOCKED');
    assert.equal(await AuditLog.countDocuments({ entityType: 'User', entityId: id, reason: 'Account locked after failed sign-in attempts' }), 1);
  });
  it('a correct password resets the counter before the limit', async () => {
    await api(admin).post('/api/users').send(mk({ username: 'omar', email: 'omar@x.com' }));
    for (let i = 0; i < 3; i += 1) await signIn('omar', 'nope-nope');
    assert.equal((await signIn('omar', 'secret123')).status, 200);
    const u = await User.findOne({ username: 'omar' });
    assert.equal(u.failedLoginAttempts, 0);
  });
  it('only SUPER_ADMIN can unlock; unlock lets the user in again', async () => {
    const mgr = (await makeUser('MANAGER')).token;
    assert.equal((await api(mgr).post(`/api/users/${id}/unlock`)).status, 403);
    const r = await api(admin).post(`/api/users/${id}/unlock`);
    assert.equal(r.status, 200);
    assert.equal(r.body.data.status, 'ACTIVE');
    assert.equal((await api(admin).post(`/api/users/${id}/unlock`)).status, 400);
    assert.equal((await signIn('lina', 'secret123')).status, 200);
  });
  it('unknown users and suspended users are not counted or unlocked', async () => {
    assert.equal((await signIn('ghost', 'whatever1')).status, 401);
    await api(admin).patch(`/api/users/${id}`).send({ isActive: false });
    assert.equal((await api(admin).get(`/api/users/${id}`)).body.data.status, 'SUSPENDED');
    assert.equal((await signIn('lina', 'secret123')).status, 403);
  });
});

describe('sign out all sessions', () => {
  it('old tokens stop working, new sign-in works', async () => {
    await api(admin).post('/api/users').send(mk({ username: 'sess', email: 'sess@x.com' }));
    const first = (await signIn('sess', 'secret123')).body;
    assert.equal((await api(first.token).get('/api/auth/me')).status, 200);
    const u = await User.findOne({ username: 'sess' });
    assert.equal((await api(admin).post(`/api/users/${u._id}/sign-out-all`)).status, 200);
    assert.equal((await api(first.token).get('/api/auth/me')).status, 401);
    const again = (await signIn('sess', 'secret123')).body;
    assert.equal((await api(again.token).get('/api/auth/me')).status, 200);
    assert.equal((await api(admin).post('/api/users/zzz/sign-out-all')).status, 400);
  });
});

describe('temporary password and forced change', () => {
  let tempPw, uid;
  it('admin creates a user with a generated temporary password, shown once', async () => {
    const r = await api(admin).post('/api/users').send({ fullName: 'Tmp User', email: 'tmp@x.com', username: 'tmpuser', role: 'SALES', generateTemporaryPassword: true });
    assert.equal(r.status, 201);
    tempPw = r.body.temporaryPassword;
    uid = r.body.data.id;
    assert.ok(tempPw && tempPw.length >= 12);
    assert.equal(r.body.data.mustChangePassword, true);
    assert.ok(!JSON.stringify((await api(admin).get(`/api/users/${uid}`)).body).includes(tempPw));
    assert.equal((await api(admin).post('/api/users').send({ fullName: 'X', email: 'x1@x.com', username: 'x1' })).status, 400);
  });
  it('blocks everything except change-password until it is changed', async () => {
    const s = await signIn('tmpuser', tempPw);
    assert.equal(s.status, 200);
    assert.equal(s.body.user.mustChangePassword, true);
    const blocked = await api(s.body.token).get('/api/customers');
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, 'PASSWORD_CHANGE_REQUIRED');
    assert.equal((await api(s.body.token).get('/api/auth/me')).status, 200);
    assert.equal((await api(s.body.token).post('/api/auth/change-password').send({ currentPassword: 'bad', newPassword: 'Brand-new-1' })).status, 400);
    assert.equal((await api(s.body.token).post('/api/auth/change-password').send({ currentPassword: tempPw, newPassword: tempPw })).status, 400);
    const ok = await api(s.body.token).post('/api/auth/change-password').send({ currentPassword: tempPw, newPassword: 'Brand-new-1' });
    assert.equal(ok.status, 200);
    assert.equal((await api(s.body.token).get('/api/auth/me')).status, 401);
    assert.notEqual((await api(ok.body.token).get('/api/customers')).body.code, 'PASSWORD_CHANGE_REQUIRED');
    assert.equal((await signIn('tmpuser', tempPw)).status, 401);
    assert.equal((await signIn('tmpuser', 'Brand-new-1')).status, 200);
    assert.equal((await User.findById(uid)).mustChangePassword, false);
  });
  it('admin reset with a generated password unlocks, forces a change and ends sessions', async () => {
    const live = (await signIn('tmpuser', 'Brand-new-1')).body.token;
    await User.updateOne({ _id: uid }, { $set: { lockedAt: new Date(), failedLoginAttempts: 5 } });
    const r = await api(admin).post(`/api/users/${uid}/reset-password`).send({ generateTemporaryPassword: true });
    assert.equal(r.status, 200);
    assert.ok(r.body.temporaryPassword);
    assert.equal((await api(live).get('/api/auth/me')).status, 401);
    const u = await User.findById(uid);
    assert.equal(u.lockedAt, null);
    assert.equal(u.mustChangePassword, true);
    assert.equal((await signIn('tmpuser', r.body.temporaryPassword)).status, 200);
    assert.equal((await api(admin).post(`/api/users/${uid}/reset-password`).send({})).status, 400);
    assert.equal(await RefreshToken.countDocuments({ userId: uid, revokedAt: null }), 0);
  });
  it('an explicit password can still be set without forcing a change', async () => {
    const r = await api(admin).post(`/api/users/${uid}/reset-password`).send({ password: 'chosen-pass-1' });
    assert.equal(r.status, 200);
    assert.equal(r.body.temporaryPassword, undefined);
    assert.equal((await User.findById(uid)).mustChangePassword, false);
  });
});
