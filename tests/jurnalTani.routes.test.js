require('dotenv').config();
process.env.JWT_SECRET = process.env.JWT_SECRET || 'jurnal-tani-route-test-only';

const { after, before, it } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const Escrow = require('../models/Escrow');
const JurnalTani = require('../models/JurnalTani');
const AuditLog = require('../models/AuditLog');
const ledger = require('../services/ledger.service');
const escrowRouter = require('../routes/escrow');
const jurnalTaniRouter = require('../routes/jurnalTani');

const originalEscrowFindOne = Escrow.findOne;
const originalJournalFindOne = JurnalTani.findOne;
const originalJournalFind = JurnalTani.find;
const originalJournalCreate = JurnalTani.create;
const originalAuditFindOne = AuditLog.findOne;
const originalAppendAuditLog = ledger.appendAuditLog;
const farmerId = new mongoose.Types.ObjectId();
const escrowId = new mongoose.Types.ObjectId();
const workspaceId = 'KOPDES_LAWALLU';

let server;
let baseUrl;
let records;
let auditEvents;

function headers() {
  const token = jwt.sign({
    id: String(farmerId),
    role: 'petani',
    workspace_id: workspaceId
  }, process.env.JWT_SECRET);
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json'
  };
}

before(async () => {
  records = [];
  auditEvents = [];
  Escrow.findOne = async () => ({ _id: escrowId, workspace_id: workspaceId, petani_id: farmerId });
  JurnalTani.findOne = async filter => records.find(record =>
    record.workspace_id === filter.workspace_id &&
    String(record.petani_id) === String(filter.petani_id) &&
    record.idempotency_key === filter.idempotency_key
  ) || null;
  JurnalTani.find = () => ({
    sort() { return this; },
    lean: async () => records
  });
  JurnalTani.create = async data => {
    const record = { ...data, _id: new mongoose.Types.ObjectId() };
    records.push(record);
    return record;
  };
  AuditLog.findOne = filter => ({
    lean: async () => auditEvents.find(event =>
      event.payload.idempotency_key === filter['payload.idempotency_key']
    ) || null
  });
  ledger.appendAuditLog = async entry => auditEvents.push(entry);

  const app = express();
  app.use(express.json());
  app.use('/api/escrow', escrowRouter);
  app.use('/api/jurnal-tani/:id', jurnalTaniRouter);
  server = await new Promise((resolve, reject) => {
    const listeningServer = app.listen(0, '127.0.0.1', () => resolve(listeningServer));
    listeningServer.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  Escrow.findOne = originalEscrowFindOne;
  JurnalTani.findOne = originalJournalFindOne;
  JurnalTani.find = originalJournalFind;
  JurnalTani.create = originalJournalCreate;
  AuditLog.findOne = originalAuditFindOne;
  ledger.appendAuditLog = originalAppendAuditLog;
  if (server && server.listening) await new Promise(resolve => server.close(resolve));
});

it('requires a UUID v4 idempotency key before creating a GAP journal', async () => {
  const response = await fetch(`${baseUrl}/api/escrow/${escrowId}/jurnal`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ aktivitas: 'Pemupukan', catatan: 'Urea', idempotency_key: 'not-a-uuid' })
  });
  assert.equal(response.status, 400);
  assert.equal(records.length, 0);
});

it('creates an audited journal once and supports the /api/jurnal-tani alias', async () => {
  const payload = {
    aktivitas: 'Penyemprotan Hama',
    catatan: 'Pengendalian hama',
    idempotency_key: '4c4a4b68-4f4d-4c93-8a27-9f7f5a344719'
  };
  const first = await fetch(`${baseUrl}/api/escrow/${escrowId}/jurnal`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(payload)
  });
  const firstBody = await first.json();
  assert.equal(first.status, 201);
  assert.equal(firstBody.jenis_aktivitas, 'Pestisida');
  assert.equal(firstBody.catatan, 'Pengendalian hama');
  assert.equal(auditEvents.length, 1);
  assert.equal(auditEvents[0].eventType, 'GAP_ACTIVITY_LOGGED');

  const retry = await fetch(`${baseUrl}/api/escrow/${escrowId}/jurnal`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ ...payload, catatan: 'Retry' })
  });
  assert.equal(retry.status, 200);
  assert.equal((await retry.json())._id, firstBody._id);
  assert.equal(records.length, 1);
  assert.equal(auditEvents.length, 1);

  const alias = await fetch(`${baseUrl}/api/jurnal-tani/${escrowId}`, { headers: headers() });
  assert.equal(alias.status, 200);
  assert.equal((await alias.json()).length, 1);
});

it('declares a unique partial compound index for journal idempotency', () => {
  const indexes = JurnalTani.schema.indexes();
  const idempotencyIndex = indexes.find(([keys]) =>
    keys.workspace_id === 1 && keys.petani_id === 1 && keys.idempotency_key === 1
  );
  assert.ok(idempotencyIndex);
  assert.equal(idempotencyIndex[1].unique, true);
  assert.deepEqual(idempotencyIndex[1].partialFilterExpression, {
    idempotency_key: { $type: 'string' }
  });
});
