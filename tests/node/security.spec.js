process.env.CORS_ORIGINS = 'https://app.example.com/, https://admin.example.com';
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const { connect, disconnect, makeUser, api, app } = require('../helpers/http');
const { createRateLimiter, buildLimiters } = require('../../src/shared/middlewares/rateLimit');
const { corsOptions, parseOrigins } = require('../../src/shared/config/cors');

before(connect);
after(disconnect);

describe('cors', () => {
  it('parses the list', () => {
    assert.deepEqual(parseOrigins(' https://a.com/ ,,https://b.com '), ['https://a.com', 'https://b.com']);
    assert.deepEqual(parseOrigins(''), []);
  });
  it('unset: same as before (any origin), warns only in production', () => {
    let warned = 0;
    assert.deepEqual(corsOptions({}, () => { warned++; }), {});
    assert.equal(warned, 0);
    corsOptions({ NODE_ENV: 'production' }, () => { warned++; });
    assert.equal(warned, 1);
  });
  it('the real app only answers listed origins', async () => {
    const ok = await request(app).get('/health').set('Origin', 'https://app.example.com');
    assert.equal(ok.headers['access-control-allow-origin'], 'https://app.example.com');
    const ok2 = await request(app).get('/health').set('Origin', 'https://admin.example.com');
    assert.equal(ok2.headers['access-control-allow-origin'], 'https://admin.example.com');
    const no = await request(app).get('/health').set('Origin', 'https://evil.example.net');
    assert.equal(no.headers['access-control-allow-origin'], undefined);
    const none = await request(app).get('/health');
    assert.equal(none.status, 200);
    const pre = await request(app).options('/api/customers').set('Origin', 'https://app.example.com').set('Access-Control-Request-Method', 'POST');
    assert.equal(pre.status, 204);
    assert.equal(pre.headers['access-control-allow-origin'], 'https://app.example.com');
  });
});

describe('rate limiter', () => {
  const mini = (limiter, status = 200) => {
    const a = express();
    a.use(express.json());
    a.post('/x', limiter, (req, res) => res.status(status).json({ ok: true }));
    return a;
  };
  it('blocks after max and says when to retry', async () => {
    const a = mini(createRateLimiter({ name: 't1', windowMs: 60000, max: 3 }));
    for (let i = 0; i < 3; i++) assert.equal((await request(a).post('/x')).status, 200);
    const r = await request(a).post('/x');
    assert.equal(r.status, 429);
    assert.equal(r.body.success, false);
    assert.ok(Number(r.headers['retry-after']) >= 1);
  });
  it('the window resets', async () => {
    const a = mini(createRateLimiter({ name: 't2', windowMs: 150, max: 1 }));
    assert.equal((await request(a).post('/x')).status, 200);
    assert.equal((await request(a).post('/x')).status, 429);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await request(a).post('/x')).status, 200);
  });
  it('login limiter counts only failures and is per username', async () => {
    const l = buildLimiters({ NODE_ENV: 'production', RATE_LIMIT_LOGIN_MAX: '2' }).login;
    const bad = mini(l, 401);
    const send = (u) => request(bad).post('/x').send({ username: u, password: 'x' });
    assert.equal((await send('Sara')).status, 401);
    assert.equal((await send('sara')).status, 401);
    assert.equal((await send('SARA')).status, 429);
    assert.equal((await send('other')).status, 401);
    const good = mini(buildLimiters({ NODE_ENV: 'production', RATE_LIMIT_LOGIN_MAX: '2' }).login, 200);
    for (let i = 0; i < 6; i++) assert.equal((await request(good).post('/x').send({ username: 'a', password: 'x' })).status, 200);
  });
  it('limits are off under test so other specs can sign in freely; invalid env falls back to defaults', async () => {
    const off = buildLimiters({ NODE_ENV: 'test' });
    let called = 0;
    for (let i = 0; i < 50; i++) off.login({}, {}, () => { called++; });
    assert.equal(called, 50);
    const l = buildLimiters({ NODE_ENV: 'production', RATE_LIMIT_LOGIN_MAX: 'abc' }).login;
    const bad = mini(l, 401);
    for (let i = 0; i < 10; i++) assert.equal((await request(bad).post('/x').send({ username: 'z' })).status, 401);
    assert.equal((await request(bad).post('/x').send({ username: 'z' })).status, 429);
  });
});

describe('the real app still works', () => {
  it('sign in and a normal call', async () => {
    const { token } = await makeUser('SUPER_ADMIN');
    assert.equal((await api(token).get('/api/settings')).status, 200);
    assert.equal((await request(app).post('/api/auth/login').send({})).status, 400);
  });
});
