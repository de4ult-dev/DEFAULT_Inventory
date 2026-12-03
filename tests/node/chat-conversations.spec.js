// DEFAULT AI: the questions a user may ask, and the conversations they keep. A conversation belongs to the user
// who asked it; nobody else can read it, and the assistant is still switched on per user.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const User = require('../../src/modules/users/user');

let admin, sales, other, salesUser, otherUser;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  ({ token: sales, user: salesUser } = await makeUser('SALES'));
  ({ token: other, user: otherUser } = await makeUser('MANAGER'));
  // the assistant is off by default; an admin switches it on for these two
  await User.updateOne({ _id: salesUser._id }, { aiAccess: 'READ' });
  // a second user with the assistant on: the point is that they still cannot reach someone else's conversation
  await User.updateOne({ _id: otherUser._id }, { aiAccess: 'READ' });
  await User.updateOne({ _id: (await makeUser('ACCOUNTANT')).user._id }, { aiAccess: 'READ' });
});
after(disconnect);

describe('DEFAULT AI: suggested questions', () => {
  it('only for a user the assistant is switched on for', async () => {
    assert.equal((await api().get('/api/chat/suggestions')).status, 401);
    assert.equal((await api(admin).get('/api/chat/suggestions')).status, 403, 'aiAccess is NONE by default');
    const r = await api(sales).get('/api/chat/suggestions');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(Array.isArray(r.body.data) && r.body.data.length > 0);
    assert.equal(r.body.lang, 'en');
  });
  it('Arabic when asked for Arabic', async () => {
    const r = await api(sales).get('/api/chat/suggestions?lang=ar');
    assert.equal(r.body.lang, 'ar');
    assert.ok(r.body.data.length > 0);
    assert.ok(r.body.data.some((q) => /[\u0600-\u06FF]/.test(q)), 'the Arabic list is in Arabic');
  });
  it('the list is what this role may ask, not another role\'s', async () => {
    const forSales = (await api(sales).get('/api/chat/suggestions')).body.data;
    const acc = (await makeUser('ACCOUNTANT'));
    await User.updateOne({ _id: acc.user._id }, { aiAccess: 'READ' });
    const forAcc = (await api(acc.token).get('/api/chat/suggestions')).body.data;
    assert.ok(forSales.length > 0 && forAcc.length > 0);
    assert.notDeepEqual(forSales, forAcc);
  });
});

describe('DEFAULT AI: saved conversations', () => {
  it('a question and its answer are saved together', async () => {
    const r = await api(sales).post('/api/chat').send({ message: 'hello' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.conversationId, 'the answer says which conversation it belongs to');
    const one = await api(sales).get(`/api/chat/conversations/${r.body.conversationId}`);
    assert.equal(one.status, 200);
    assert.equal(one.body.data.messageCount, 2);
    assert.equal(one.body.data.messages[0].role, 'user');
    assert.equal(one.body.data.messages[0].text, 'hello');
    assert.equal(one.body.data.messages[1].role, 'assistant');
    assert.ok(one.body.data.messages[1].text.length > 0);
    assert.equal(one.body.data.title, 'hello');
  });

  it('a second question in the same conversation is appended to it', async () => {
    const first = (await api(sales).post('/api/chat').send({ message: 'hello' })).body.conversationId;
    const second = await api(sales).post('/api/chat').send({ message: 'hello again', conversationId: first });
    assert.equal(second.status, 200);
    assert.equal(second.body.conversationId, first, 'the same conversation, not a new one');
    const one = (await api(sales).get(`/api/chat/conversations/${first}`)).body.data;
    assert.equal(one.messageCount, 4);
    assert.deepEqual(one.messages.filter((m) => m.role === 'user').map((m) => m.text), ['hello', 'hello again']);
  });

  it('the list is the user\'s own, newest first', async () => {
    const r = await api(sales).get('/api/chat/conversations');
    assert.equal(r.status, 200);
    assert.ok(r.body.total >= 2);
    assert.ok(r.body.data.every((c) => c.id && c.title));
    const stamps = r.body.data.map((c) => new Date(c.lastAt).getTime());
    assert.deepEqual(stamps, [...stamps].sort((a, b) => b - a));
  });

  it('another user cannot read, add to, or delete it', async () => {
    const id = (await api(sales).post('/api/chat').send({ message: 'hello' })).body.conversationId;
    assert.equal((await api(other).get(`/api/chat/conversations/${id}`)).status, 404);
    assert.equal((await api(other).delete(`/api/chat/conversations/${id}`)).status, 404);
    assert.equal((await api(other).post('/api/chat').send({ message: 'hello', conversationId: id })).status, 404);
    assert.equal((await api(sales).get(`/api/chat/conversations/${id}`)).status, 200, 'the owner still reads it');
  });

  it('deleting one removes it, and a bad id is refused', async () => {
    const id = (await api(sales).post('/api/chat').send({ message: 'hello' })).body.conversationId;
    assert.equal((await api(sales).delete(`/api/chat/conversations/${id}`)).status, 200);
    assert.equal((await api(sales).get(`/api/chat/conversations/${id}`)).status, 404);
    assert.equal((await api(sales).delete(`/api/chat/conversations/${id}`)).status, 404);
    assert.equal((await api(sales).get('/api/chat/conversations/xyz')).status, 400);
    assert.equal((await api(sales).post('/api/chat').send({ message: 'hello', conversationId: 'xyz' })).status, 400);
  });

  it('nothing is saved when the assistant is off', async () => {
    const noAi = await makeUser('SALES');
    assert.equal((await api(noAi.token).post('/api/chat').send({ message: 'hello' })).status, 403);
    assert.equal((await api(noAi.token).get('/api/chat/conversations')).status, 403);
    assert.equal((await api(noAi.token).get('/api/chat/suggestions')).status, 403);
  });
});
