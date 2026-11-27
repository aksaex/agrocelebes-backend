require('dotenv').config();

const { after, before, it } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const AuditLog = require('../models/AuditLog');
const ForwardContract = require('../models/ForwardContract');
const InputAllocation = require('../models/InputAllocation');
const User = require('../models/User');
const adminRouter = require('../routes/admin');
const auditRouter = require('../routes/audit');
const kiosRouter = require('../routes/kios');

const originalJwtSecret = process.env.JWT_SECRET;
const originalUserCountDocuments = User.countDocuments;
const originalUserDistinct = User.distinct;
const originalUserAggregate = User.aggregate;
const originalContractAggregate = ForwardContract.aggregate;
const originalAuditFind = AuditLog.find;
const originalAuditCountDocuments = AuditLog.countDocuments;
const originalAllocationFind = InputAllocation.find;
const validActorId = '0123456789abcdef01234567';
let server;
let baseUrl;
let capturedAuditFilter;
let capturedSkip;
let capturedLimit;

const tokenFor = (role, id = validActorId) => jwt.sign({
  id,
  role,
  workspace_id: role === 'admin' ? null : 'KOPDES_LAWALLU'
}, process.env.JWT_SECRET);

before(async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'role-routes-test-secret';
  User.countDocuments = async () => 10;
  User.distinct = async () => ['KOPDES_LAWALLU', 'KOPDES_OTHER'];
  User.aggregate = async () => [{ rataRataLyri: 78.5 }];
  ForwardContract.aggregate = async () => [{
    totalKontrak: 3,
    totalTonase: 90,
    rataRataMaeTimbangan: 125
  }];
  AuditLog.find = (filter) => {
    capturedAuditFilter = filter;
    return {
      sort() { return this; },
      skip(value) { capturedSkip = value; return this; },
      limit(value) { capturedLimit = value; return this; },
      populate() { return this; },
      lean: async () => [{
        _id: 'audit-1',
        actor_id: { nama: 'Pengurus', role: 'logistik' },
        event_type: 'INPUT_DELIVERED',
        workspace_id: 'KOPDES_LAWALLU',
        signature_sha256: 'abc123',
        timestamp: new Date().toISOString()
      }]
    };
  };
  AuditLog.countDocuments = async () => 21;
  InputAllocation.find = () => ({
    populate() { return this; },
    sort() { return this; },
    lean: async () => []
  });

  const app = express();
  app.use(express.json());
  app.use('/api/admin', adminRouter);
  app.use('/api/audit', auditRouter);
  app.use('/api/kios', kiosRouter);
  server = await new Promise((resolve, reject) => {
    const listeningServer = app.listen(0, '127.0.0.1', () => resolve(listeningServer));
    listeningServer.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  process.env.JWT_SECRET = originalJwtSecret;
  User.countDocuments = originalUserCountDocuments;
  User.distinct = originalUserDistinct;
  User.aggregate = originalUserAggregate;
  ForwardContract.aggregate = originalContractAggregate;
  AuditLog.find = originalAuditFind;
  AuditLog.countDocuments = originalAuditCountDocuments;
  InputAllocation.find = originalAllocationFind;
  if (server && server.listening) await new Promise(resolve => server.close(resolve));
});

it('allows legacy Kios/Logistik tokens to use KUD saprotan routes', async () => {
  const headers = { Authorization: `Bearer ${tokenFor('kios')}` };
  const pending = await fetch(`${baseUrl}/api/kios/pending`, { headers });
  assert.equal(pending.status, 200);
  assert.deepEqual(await pending.json(), []);

  const delivery = await fetch(`${baseUrl}/api/kios/deliver`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ allocation_id: 'invalid' })
  });
  assert.equal(delivery.status, 400);
});

it('returns paginated, globally filterable audit logs to admin', async () => {
  const response = await fetch(
    `${baseUrl}/api/audit/logs?workspace_id=KOPDES_LAWALLU&event_type=INPUT_DELIVERED&actor_id=${validActorId}&page=2&limit=10`,
    { headers: { Authorization: `Bearer ${tokenFor('admin')}` } }
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(capturedAuditFilter.workspace_id, 'KOPDES_LAWALLU');
  assert.equal(capturedAuditFilter.event_type, 'INPUT_DELIVERED');
  assert.equal(String(capturedAuditFilter.actor_id), validActorId);
  assert.equal(capturedSkip, 10);
  assert.equal(capturedLimit, 10);
  assert.equal(body.logs[0].actor_id.role, 'kud');
  assert.equal(body.pagination.total, 21);
  assert.equal(body.pagination.totalPages, 3);

  const denied = await fetch(`${baseUrl}/api/audit/logs`, {
    headers: { Authorization: `Bearer ${tokenFor('kud')}` }
  });
  assert.equal(denied.status, 403);
});

it('provides global contract and role totals to admin stats', async () => {
  const response = await fetch(`${baseUrl}/api/admin/stats`, {
    headers: { Authorization: `Bearer ${tokenFor('admin')}` }
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    totalUsers: 10,
    totalPetani: 10,
    totalKud: 10,
    totalPabrik: 10,
    totalKontrak: 3,
    totalTonase: 90,
    totalKlasterAktif: 2,
    rataRataLyri: 78.5,
    rataRataMaeTimbangan: 125
  });
});
