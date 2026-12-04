const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const Cashbox = require('../../src/modules/treasury/cashbox');

// Zakat: the SUPER_ADMIN sets one percentage in settings, the panel applies it to a base amount the
// user types (or takes a fixed amount), and the result is filed as a ZAKAT expense in one currency.
let admin, mgr, acc, boxUsd, boxKz;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  mgr = (await makeUser('MANAGER')).token;
  acc = (await makeUser('ACCOUNTANT')).token;
  boxUsd = await Cashbox.create({ name: 'Zakat USD box', currency: 'USD', balance: 1000 });
  boxKz = await Cashbox.create({ name: 'Zakat Kz box', currency: 'Kz', balance: 500000 });
});
after(disconnect);

const box = async (b) => (await Cashbox.findById(b._id)).balance;
const quote = (t, qs) => api(t).get(`/api/expenses/zakat-quote?${qs}`);

describe('zakat rate and quote', () => {
  it('starts unset, and only a SUPER_ADMIN can configure it', async () => {
    const r = await api(acc).get('/api/settings');
    assert.equal(r.status, 200);
    assert.equal(r.body.data.zakatRate, null, 'no rate is assumed before someone configures one');
    assert.equal(r.body.data.zakatConfigured, false);

    assert.equal((await api(mgr).put('/api/settings').send({ zakatRate: 3 })).status, 403);
    assert.equal((await api(acc).put('/api/settings').send({ zakatRate: 3 })).status, 403);

    for (const bad of [-1, 101, '2.5', true]) {
      assert.equal((await api(admin).put('/api/settings').send({ zakatRate: bad })).status, 400, `rate ${bad}`);
    }

    // an explicit zero is a configuration, and it stays zero rather than turning into "unset"
    const zero = await api(admin).put('/api/settings').send({ zakatRate: 0 });
    assert.equal(zero.status, 200);
    assert.equal(zero.body.data.zakatRate, 0);
    assert.equal(zero.body.data.zakatConfigured, true);
    assert.equal((await api(acc).get('/api/settings')).body.data.zakatRate, 0);

    // null clears it back to unset
    const cleared = await api(admin).put('/api/settings').send({ zakatRate: null });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.data.zakatRate, null);
    assert.equal(cleared.body.data.zakatConfigured, false);
  });

  it('a percentage quote or expense is refused with a configuration code while the rate is unset', async () => {
    const q = await quote(acc, 'method=PERCENT&baseAmount=25000');
    assert.equal(q.status, 409);
    assert.equal(q.body.code, 'ZAKAT_RATE_NOT_SET');
    assert.match(q.body.message, /not configured/i);

    const created = await api(admin).post('/api/expenses').send({
      cashboxId: String(boxUsd._id), currency: 'USD',
      zakat: { method: 'PERCENT', baseAmount: 25000 },
    });
    assert.equal(created.status, 409);
    assert.equal(created.body.code, 'ZAKAT_RATE_NOT_SET');

    // a fixed amount does not need a rate
    const fixed = await api(admin).post('/api/expenses').send({
      cashboxId: String(boxUsd._id), currency: 'USD',
      zakat: { method: 'FIXED', amount: 5 },
    });
    assert.equal(fixed.status, 201, JSON.stringify(fixed.body));
  });

  it('the quote applies the configured rate to the base, in the base currency only', async () => {
    await api(admin).put('/api/settings').send({ zakatRate: 2.5 });
    const r = await quote(acc, 'method=PERCENT&baseAmount=25000&currency=USD');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data, {
      method: 'PERCENT', ratePercent: 2.5, baseAmount: 25000, amount: 625, currency: 'USD',
    });
  });

  it('a fixed amount needs no base, and bad input is refused', async () => {
    const fixed = await quote(acc, 'method=FIXED&amount=700.505');
    assert.equal(fixed.status, 200);
    assert.equal(fixed.body.data.amount, 700.51);
    assert.equal(fixed.body.data.baseAmount, null);

    assert.equal((await quote(acc, 'method=PERCENT&baseAmount=0')).status, 400);
    assert.equal((await quote(acc, 'method=PERCENT')).status, 400);
    assert.equal((await quote(acc, 'method=FIXED&amount=0')).status, 400);
    assert.equal((await quote(acc, 'method=PERCENTAGE&baseAmount=10')).status, 400);
    assert.equal((await api().get('/api/expenses/zakat-quote?baseAmount=10')).status, 401);
  });

  it('an explicit zero refuses a percentage quote for a different reason than unset', async () => {
    await api(admin).put('/api/settings').send({ zakatRate: 0 });
    const r = await quote(acc, 'method=PERCENT&baseAmount=25000');
    assert.equal(r.status, 400);
    assert.match(r.body.message, /rate is 0/i);
    assert.notEqual(r.body.code, 'ZAKAT_RATE_NOT_SET');
    const fixed = await quote(acc, 'method=FIXED&amount=100');
    assert.equal(fixed.status, 200, 'a fixed amount still works');
    await api(admin).put('/api/settings').send({ zakatRate: 2.5 });
  });
});

describe('zakat expense', () => {
  it('a percentage zakat expense files itself under ZAKAT and takes the amount from the rate', async () => {
    const before = await box(boxUsd);
    const r = await api(admin).post('/api/expenses').send({
      cashboxId: String(boxUsd._id), currency: 'USD', date: '2026-11-30',
      description: 'Zakat on the year profit',
      zakat: { method: 'PERCENT', baseAmount: 25000 },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.amount, 625);
    assert.equal(r.body.data.currency, 'USD');
    assert.equal(r.body.data.category, 'ZAKAT');
    assert.deepEqual(r.body.data.zakat, { method: 'PERCENT', ratePercent: 2.5, baseAmount: 25000, amount: 625 });
    assert.equal(await box(boxUsd), before - 625);

    // it shows up in the category list and in the expense detail
    const cats = await api(acc).get('/api/expenses/categories');
    assert.ok(cats.body.data.includes('ZAKAT'));
    const one = await api(acc).get(`/api/expenses/${r.body.data.id}`);
    assert.equal(one.body.data.zakat.amount, 625);
  });

  it('a fixed zakat amount is used as typed, in the cashbox currency', async () => {
    const before = await box(boxKz);
    const r = await api(admin).post('/api/expenses').send({
      cashboxId: String(boxKz._id), currency: 'Kz',
      zakat: { method: 'FIXED', amount: 12000.5 },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.amount, 12000.5);
    assert.equal(r.body.data.category, 'ZAKAT');
    assert.equal(r.body.data.zakat.method, 'FIXED');
    assert.equal(r.body.data.zakat.baseAmount, null);
    assert.equal(await box(boxKz), before - 12000.5);
  });

  it('a zakat expense still needs a cashbox and a good base, and an ordinary expense has no zakat block', async () => {
    assert.equal((await api(acc).post('/api/expenses').send({
      currency: 'USD', zakat: { method: 'PERCENT', baseAmount: 1000 },
    })).status, 400);
    assert.equal((await api(acc).post('/api/expenses').send({
      cashboxId: String(boxUsd._id), currency: 'USD', zakat: { method: 'PERCENT', baseAmount: -5 },
    })).status, 400);
    assert.equal((await api(acc).post('/api/expenses').send({
      cashboxId: String(boxUsd._id), currency: 'USD', zakat: 'yes',
    })).status, 400);

    const plain = await api(admin).post('/api/expenses').send({
      cashboxId: String(boxUsd._id), currency: 'USD', amount: 40, category: 'OFFICE',
    });
    assert.equal(plain.status, 201, JSON.stringify(plain.body));
    assert.equal(plain.body.data.zakat, null);
  });
});
