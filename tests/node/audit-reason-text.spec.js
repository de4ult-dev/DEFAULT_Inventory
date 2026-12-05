const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { connect, disconnect, makeUser, api } = require('../helpers/http');
const seed = require('../helpers/seed');
const AuditLog = require('../../src/shared/models/auditLog');

// Every audit entry keeps the sentence it was written with. Alongside it the entry now carries a key a
// client can translate and an Arabic sentence built from the type, the action and the document number.
// Rows written before this existed must still read exactly as they did.
let admin, prod;
before(async () => {
  await connect();
  admin = (await makeUser('SUPER_ADMIN')).token;
  prod = await seed.product(admin, { openingStock: 10, prices: { cash: 5, credit: 5, wholesale: 5 } });
});
after(disconnect);

const listAudit = (query = '') => api(admin).get(`/api/audit-logs?limit=200${query}`);

describe('audit reason text', () => {
  it('a new entry carries the key and the Arabic sentence, and keeps its English sentence', async () => {
    const created = await api(admin).post('/api/proformas').send({ items: [{ productId: prod.id, quantity: 2 }] });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const number = created.body.data.number;

    const row = await AuditLog.findOne({ entityType: 'Proforma', entityNumber: number }).lean();
    assert.ok(row, 'the entry was written');
    assert.equal(row.reasonKey, 'Proforma:CREATE');
    assert.equal(row.reasonAr, `إنشاء عرض سعر ${number}`);
    assert.match(row.reason, /Created proforma/);
    assert.equal(row.reasonParams.action, 'CREATE');
    assert.equal(row.reasonParams.entityType, 'Proforma');
  });

  it('the API returns the key and the Arabic sentence next to the English one', async () => {
    const res = await listAudit('&type=Proforma');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const row = res.body.data.find((r) => r.action === 'CREATE' && /^PRO-/.test(r.reference));
    assert.ok(row, 'proforma row is listed');
    assert.equal(row.reasonKey, 'Proforma:CREATE');
    assert.match(row.reasonAr, /^إنشاء عرض سعر PRO-/);
    assert.match(row.reason, /Created proforma/);
  });

  it('a row written before this change still reads, and gets the Arabic sentence on the way out', async () => {
    const old = await AuditLog.create({
      entityType: 'Invoice', action: 'POST', entityNumber: 'INV-OLD-1', reason: 'Posted invoice INV-OLD-1',
    });
    const res = await listAudit('&type=Invoice');
    const row = res.body.data.find((r) => r.id === String(old._id));
    assert.ok(row, 'old row is listed');
    assert.equal(row.reason, 'Posted invoice INV-OLD-1');
    assert.equal(row.reasonKey, 'Invoice:POST');
    assert.equal(row.reasonAr, 'ترحيل فاتورة بيع INV-OLD-1');
  });

  it('an unknown entity type is not given an invented Arabic sentence', async () => {
    const odd = await AuditLog.create({
      entityType: 'MysteryThing', action: 'CREATE', entityNumber: 'MY-1', reason: 'Something happened',
    });
    const res = await api(admin).get(`/api/audit-logs?limit=200&entityId=${odd.entityId || ''}`);
    const listed = (await listAudit('')).body.data.find((r) => r.id === String(odd._id));
    assert.ok(listed, `row listed (${res.status})`);
    assert.equal(listed.reason, 'Something happened');
    assert.equal(listed.reasonAr, '');
    assert.equal(listed.reasonKey, 'MysteryThing:CREATE');
  });
});
