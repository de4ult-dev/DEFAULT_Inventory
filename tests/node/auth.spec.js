const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { request, app, connect, disconnect, makeUser, api, sentEmails } = require('../helpers/http');
const User = require('../../src/modules/users/user');

const body = (over = {}) => ({
  fullName: 'Ali Test', email: 'ali@test.local', companyName: 'Acme',
  username: 'ali', password: 'secret123', confirmPassword: 'secret123', ...over,
});

before(connect);
after(disconnect);

describe('health and 404', () => {
  it('GET /health', async () => {
    const r = await request(app).get('/health');
    assert.equal(r.status, 200);
    assert.equal(r.body.success, true);
  });
  it('unknown route gives 404', async () => {
    assert.equal((await request(app).get('/api/nope')).status, 404);
  });
});

describe('signup', () => {
  it('first user becomes SUPER_ADMIN, second becomes SALES', async () => {
    const a = await request(app).post('/api/auth/signup').send(body());
    assert.equal(a.status, 201);
    assert.equal(a.body.user.role, 'SUPER_ADMIN');
    assert.ok(a.body.token);
    const b = await request(app).post('/api/auth/signup').send(body({ email: 'b@test.local', username: 'bob' }));
    assert.equal(b.status, 201);
    assert.equal(b.body.user.role, 'SALES');
  });
  it('missing fields give 400', async () => {
    assert.equal((await request(app).post('/api/auth/signup').send({ username: 'x' })).status, 400);
  });
  it('password mismatch gives 400', async () => {
    const r = await request(app).post('/api/auth/signup').send(body({ username: 'm1', email: 'm1@t.l', confirmPassword: 'other' }));
    assert.equal(r.status, 400);
  });
  it('short password gives 400', async () => {
    const r = await request(app).post('/api/auth/signup').send(body({ username: 'm2', email: 'm2@t.l', password: '123', confirmPassword: '123' }));
    assert.equal(r.status, 400);
  });
  it('duplicate username or email gives 409', async () => {
    assert.equal((await request(app).post('/api/auth/signup').send(body())).status, 409);
    assert.equal((await request(app).post('/api/auth/signup').send(body({ username: 'new_name' }))).status, 409);
  });
});

describe('login and me', () => {
  it('login with username works and /me returns the user', async () => {
    const r = await request(app).post('/api/auth/login').send({ username: 'ali', password: 'secret123' });
    assert.equal(r.status, 200);
    assert.ok(r.body.token);
    const me = await api(r.body.token).get('/api/auth/me');
    assert.equal(me.status, 200);
    assert.equal(me.body.user.username, 'ali');
    assert.equal(me.body.user.passwordHash, undefined);
  });
  it('login with email works', async () => {
    const r = await request(app).post('/api/auth/login').send({ username: 'ali@test.local', password: 'secret123' });
    assert.equal(r.status, 200);
  });
  it('wrong password gives 401, missing fields give 400', async () => {
    assert.equal((await request(app).post('/api/auth/login').send({ username: 'ali', password: 'bad' })).status, 401);
    assert.equal((await request(app).post('/api/auth/login').send({})).status, 400);
  });
  it('inactive account gets 403', async () => {
    await User.updateOne({ username: 'bob' }, { isActive: false });
    const r = await request(app).post('/api/auth/login').send({ username: 'bob', password: 'secret123' });
    assert.equal(r.status, 403);
  });
  it('/me without or with a bad token gives 401', async () => {
    assert.equal((await api().get('/api/auth/me')).status, 401);
    assert.equal((await api('garbage').get('/api/auth/me')).status, 401);
  });
});

describe('roles', () => {
  it('a VIEWER can list customers (200) but cannot create one (403)', async () => {
    const { token } = await makeUser('VIEWER');
    assert.equal((await api(token).get('/api/customers')).status, 200);
    const r = await api(token).post('/api/customers').send({ name: 'X', phone: '1', city: 'Y' });
    assert.equal(r.status, 403);
  });
});

describe('password reset', () => {
  it('forgot-password answers the same for known and unknown email, and only sends to known', async () => {
    const before = sentEmails.length;
    const a = await request(app).post('/api/auth/forgot-password').send({ email: 'ali@test.local' });
    const b = await request(app).post('/api/auth/forgot-password').send({ email: 'nobody@test.local' });
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(a.body.message, b.body.message);
    assert.equal(sentEmails.length, before + 1);
    assert.equal((await request(app).post('/api/auth/forgot-password').send({})).status, 400);
  });
  it('reset-password rejects a bad token, accepts a valid one once', async () => {
    const bad = await request(app).post('/api/auth/reset-password').send({ token: 'nope', password: 'Newpass123!' });
    assert.equal(bad.status, 400);
    const raw = 'abc123rawtoken';
    await User.updateOne({ username: 'ali' }, {
      resetPasswordTokenHash: crypto.createHash('sha256').update(raw).digest('hex'),
      resetPasswordExpiresAt: new Date(Date.now() + 60000),
    });
    const ok = await request(app).post('/api/auth/reset-password').send({ token: raw, password: 'Newpass123!', confirmPassword: 'Newpass123!' });
    assert.equal(ok.status, 200);
    const login = await request(app).post('/api/auth/login').send({ username: 'ali', password: 'Newpass123!' });
    assert.equal(login.status, 200);
    const reuse = await request(app).post('/api/auth/reset-password').send({ token: raw, password: 'Another123!' });
    assert.equal(reuse.status, 400);
  });
});

describe('password rules and the reset cooldown', () => {
  const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');

  it('GET /api/auth/password-rules lists the four rules the screens tick off', async () => {
    const r = await request(app).get('/api/auth/password-rules');
    assert.equal(r.status, 200);
    assert.equal(r.body.minLength, 8);
    assert.deepEqual(r.body.rules.map((x) => x.label), [
      'At least 8 characters',
      'Upper and lower case letters',
      'At least one number',
      'At least one special character',
    ]);
    assert.deepEqual(r.body.strengthLabels, ['Weak', 'Fair', 'Good', 'Strong']);
  });

  it('reset-password names every rule the password breaks', async () => {
    const raw = 'rulesrawtoken1';
    await User.updateOne({ username: 'ali' }, {
      resetPasswordTokenHash: sha(raw),
      resetPasswordExpiresAt: new Date(Date.now() + 60000),
    });
    const weak = await request(app).post('/api/auth/reset-password').send({ token: raw, password: 'short' });
    assert.equal(weak.status, 400);
    assert.deepEqual(weak.body.failed.map((f) => f.id), ['length', 'case', 'number', 'special']);
    assert.equal(weak.body.strength, 'Weak');
    const partial = await request(app).post('/api/auth/reset-password').send({ token: raw, password: 'longenough1' });
    assert.equal(partial.status, 400);
    assert.deepEqual(partial.body.failed.map((f) => f.id), ['case', 'special']);
    const ok = await request(app).post('/api/auth/reset-password').send({ token: raw, password: 'Str0ng-pass', confirmPassword: 'Str0ng-pass' });
    assert.equal(ok.status, 200);
  });

  it('forgot-password masks the address and promises a 30-minute link', async () => {
    const { user } = await makeUser('SALES');
    const before = sentEmails.length;
    const r = await request(app).post('/api/auth/forgot-password').send({ email: user.email });
    assert.equal(r.status, 200);
    assert.equal(r.body.maskedEmail, `${user.email[0]}***${user.email.slice(user.email.indexOf('@'))}`);
    assert.equal(r.body.linkValidMinutes, 30);
    assert.equal(r.body.resendInSeconds, 45);
    assert.equal(sentEmails.length, before + 1);

    // the token the mail carries really lives 30 minutes
    const token = new URL(sentEmails[sentEmails.length - 1].link).searchParams.get('token');
    const saved = await User.findById(user._id).select('+resetPasswordTokenHash +resetPasswordExpiresAt');
    assert.equal(saved.resetPasswordTokenHash, sha(token));
    const minutes = (saved.resetPasswordExpiresAt.getTime() - Date.now()) / 60000;
    assert.ok(minutes > 29 && minutes <= 30, `link lives ${minutes} minutes`);
  });

  it('resend-reset refuses inside the cooldown and works after it', async () => {
    const { user } = await makeUser('SALES');
    process.env.RESET_RESEND_COOLDOWN_SECONDS = '45';
    try {
      const first = await request(app).post('/api/auth/forgot-password').send({ email: user.email });
      assert.equal(first.status, 200);
      const before = sentEmails.length;
      const blocked = await request(app).post('/api/auth/resend-reset').send({ email: user.email });
      assert.equal(blocked.status, 429);
      assert.ok(blocked.body.retryAfterSeconds > 0 && blocked.body.retryAfterSeconds <= 45);
      assert.equal(sentEmails.length, before, 'nothing is sent inside the cooldown');

      process.env.RESET_RESEND_COOLDOWN_SECONDS = '0';
      const again = await request(app).post('/api/auth/resend-reset').send({ email: user.email });
      assert.equal(again.status, 200);
      assert.equal(sentEmails.length, before + 1);
      assert.equal(again.body.resendInSeconds, 0);
    } finally {
      delete process.env.RESET_RESEND_COOLDOWN_SECONDS;
    }
    assert.equal((await request(app).post('/api/auth/resend-reset').send({})).status, 400);
  });

  it('a resend to an address with no account waits the same and gives nothing away', async () => {
    const before = sentEmails.length;
    const a = await request(app).post('/api/auth/forgot-password').send({ email: 'ghost@test.local' });
    assert.equal(a.status, 200);
    assert.equal(sentEmails.length, before, 'no mail to an address with no account');
    const b = await request(app).post('/api/auth/resend-reset').send({ email: 'ghost@test.local' });
    assert.equal(b.status, 429);
    assert.ok(b.body.retryAfterSeconds > 0);
  });
});
