require('dotenv').config();
process.env.JWT_SECRET = process.env.JWT_SECRET || 'onboarding-route-test-secret';

const { after, before, it } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const ForwardContract = require('../models/ForwardContract');
const ledger = require('../services/ledger.service');
const userRouter = require('../routes/user');

const originalFindOne = User.findOne;
const originalUserFind = User.find;
const originalContractFind = ForwardContract.find;
const originalSave = User.prototype.save;
const originalAppendAuditLog = ledger.appendAuditLog;
const validActorId = '0123456789abcdef01234567';
const workspaceId = 'KOPDES_LAWALLU';
let server;
let baseUrl;
let savedFarmer;
let auditEvent;

const token = jwt.sign({
  id: validActorId,
  role: 'kud',
  workspace_id: workspaceId
}, process.env.JWT_SECRET);

before(async () => {
  User.findOne = () => ({
    select() { return this; },
    lean: async () => null
  });
  User.prototype.save = async function save() {
    await this.validate();
    savedFarmer = this;
    return this;
  };
  ledger.appendAuditLog = async event => {
    auditEvent = event;
    return { _id: 'audit-id' };
  };

  const app = express();
  app.use(express.json());
  app.use('/api/user', userRouter);
  server = await new Promise((resolve, reject) => {
    const listeningServer = app.listen(0, '127.0.0.1', () => resolve(listeningServer));
    listeningServer.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  User.findOne = originalFindOne;
  User.find = originalUserFind;
  ForwardContract.find = originalContractFind;
  User.prototype.save = originalSave;
  ledger.appendAuditLog = originalAppendAuditLog;
  if (server?.listening) await new Promise(resolve => server.close(resolve));
});

it('onboards a consenting farmer, derives polygon area, and records the audit event', async () => {
  const polygon = {
    type: 'Polygon',
    coordinates: [[
      [119, -4],
      [119.001, -4],
      [119.001, -4.001],
      [119, -4.001],
      [119, -4]
    ]]
  };
  const response = await fetch(`${baseUrl}/api/user/kopdes/onboard-petani`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      nama: 'Petani Baru',
      email: 'petani-baru@example.test',
      no_hp: '08123456789',
      luas_lahan_ha: 0.1,
      status_klaster: 'cadangan_buffer',
      koordinat_lokasi: { lat: -4.0005, lng: 119.0005 },
      lahan_polygon: polygon,
      lama_berusaha_tani: 3,
      riwayat_panen: [],
      catatan_keuangan: [],
      explicit_consent: { disetujui: true }
    })
  });

  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.petani.status_klaster, 'cadangan_buffer');
  assert.ok(body.petani.profil_lahan.luas_lahan_ha > 1);
  assert.equal(savedFarmer.workspace_id, workspaceId);
  assert.equal(String(savedFarmer.kopdes_id), validActorId);
  assert.equal(savedFarmer.explicit_consent.disetujui, true);
  assert.equal(auditEvent.eventType, 'KOPDES_ONBOARDED_FARMER');
  assert.equal(auditEvent.workspaceId, workspaceId);
});

it('rejects onboarding without explicit UU PDP consent', async () => {
  const response = await fetch(`${baseUrl}/api/user/kopdes/onboard-petani`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      nama: 'Petani Tanpa Consent',
      email: 'no-consent@example.test',
      no_hp: '08123456789',
      luas_lahan_ha: 1,
      status_klaster: 'inti',
      explicit_consent: { disetujui: false }
    })
  });

  assert.equal(response.status, 400);
});

it('returns workspace buffer compliance metrics to a KUD operator', async () => {
  const clusterFarmers = [
    { status_klaster: 'inti', profil_lahan: { luas_lahan_ha: 5.5 } },
    { status_klaster: 'cadangan_buffer', profil_lahan: { luas_lahan_ha: 1.5 } }
  ];
  User.find = () => ({
    select() { return this; },
    lean: async () => clusterFarmers
  });
  ForwardContract.find = () => ({
    select() { return this; },
    sort() { return this; },
    lean: async () => []
  });

  const response = await fetch(`${baseUrl}/api/user/klaster/summary`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.luas_inti_ha, 5.5);
  assert.equal(body.luas_buffer_ha, 1.5);
  assert.equal(body.rasio_buffer_persen, 27.27);
  assert.equal(body.memenuhi_buffer_28, false);
  assert.equal(body.jumlah_petani, 2);
});
