require('dotenv').config();
process.env.JWT_SECRET = process.env.JWT_SECRET || 'logistics-flow-test-only';

const { after, before, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');
const ForwardContract = require('../models/ForwardContract');
const LogisticsTrip = require('../models/LogisticsTrip');
const AuditLog = require('../models/AuditLog');
const logisticsRouter = require('../routes/logistics');

const runMongoIntegration = Boolean(process.env.MONGO_URI) && process.env.SKIP_MONGO_INTEGRATION !== 'true';

describe('Digital logistics trip flow', { skip: !runMongoIntegration }, () => {
  const workspaceId = 'KOPDES_LAWALLU';
  let server;
  let baseUrl;
  let pabrik;
  let kopdes;
  let contract;
  let tripId;
  let testPrefix;

  const tokenFor = user => jwt.sign({
    id: String(user._id),
    role: user.role,
    workspace_id: workspaceId
  }, process.env.JWT_SECRET, { expiresIn: '1h' });

  const request = (path, user, options = {}) => fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${tokenFor(user)}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  });

  before(async () => {
    await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 10000 });
    await LogisticsTrip.init();
    testPrefix = crypto.randomUUID();
    [kopdes, pabrik] = await User.create([
      {
        nama: 'Logistics Flow Kopdes',
        email: `logistics-kopdes-${testPrefix}@integration.test`,
        password: 'integration-test',
        role: 'kud',
        no_hp: `${testPrefix}-k`,
        workspace_id: workspaceId
      },
      {
        nama: 'Logistics Flow Pabrik',
        email: `logistics-pabrik-${testPrefix}@integration.test`,
        password: 'integration-test',
        role: 'pabrik',
        no_hp: `${testPrefix}-p`,
        workspace_id: workspaceId
      }
    ]);
    contract = await ForwardContract.create({
      workspace_id: workspaceId,
      nomor_kontrak: `FC-LOG-${testPrefix}`,
      kopdes_id: kopdes._id,
      pabrik_id: pabrik._id,
      dp_amount_rp: 1000000,
      status: 'in_progress'
    });

    const app = express();
    app.use(express.json());
    app.use('/api/logistics', logisticsRouter);
    server = await new Promise((resolve, reject) => {
      const listeningServer = app.listen(0, '127.0.0.1', () => resolve(listeningServer));
      listeningServer.once('error', reject);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    try {
      if (mongoose.connection.readyState === 1) {
        if (tripId) await LogisticsTrip.deleteOne({ _id: tripId });
        if (contract) await ForwardContract.deleteOne({ _id: contract._id });
        if (kopdes && pabrik) {
          await User.deleteMany({ _id: { $in: [kopdes._id, pabrik._id] } });
        }
      }
    } finally {
      if (server && server.listening) {
        await new Promise(resolve => server.close(resolve));
      }
      await mongoose.disconnect();
    }
  });

  it('creates a dispatch, advances delivery status, and records ledger events', async () => {
    const createResponse = await request('/api/logistics', kopdes, {
      method: 'POST',
      body: JSON.stringify({
        contract_id: String(contract._id),
        nomor_surat_jalan: `SJ-${testPrefix}`,
        nama_supir: 'Supir Uji',
        plat_kendaraan: 'DD 1234 AC',
        koridor_rute: 'Lawallu - Pabrik Parepare',
        tarif_flat_per_ton: 125000,
        estimasi_tonase: 12.5
      })
    });
    assert.equal(createResponse.status, 201);
    const created = await createResponse.json();
    tripId = created.trip._id;
    assert.equal(created.trip.status, 'scheduled');

    const factoryListResponse = await request('/api/logistics', pabrik);
    assert.equal(factoryListResponse.status, 200);
    const trips = await factoryListResponse.json();
    assert.equal(trips.length, 1);
    assert.equal(trips[0]._id, tripId);
    assert.equal(trips[0].contract_id.nomor_kontrak, contract.nomor_kontrak);

    const transitResponse = await request(`/api/logistics/${tripId}/status`, pabrik, {
      method: 'PUT',
      body: JSON.stringify({ status: 'in_transit' })
    });
    assert.equal(transitResponse.status, 200);
    const transit = (await transitResponse.json()).trip;
    assert.equal(transit.status, 'in_transit');
    assert.ok(transit.waktu_berangkat);

    const deliveredResponse = await request(`/api/logistics/${tripId}/status`, pabrik, {
      method: 'PUT',
      body: JSON.stringify({ status: 'delivered' })
    });
    assert.equal(deliveredResponse.status, 200);
    const delivered = (await deliveredResponse.json()).trip;
    assert.equal(delivered.status, 'delivered');
    assert.ok(delivered.waktu_tiba);
    assert.equal(await AuditLog.countDocuments({
      event_type: 'LOGISTICS_DISPATCHED',
      'payload.trip_id': tripId
    }), 1);
    assert.equal(await AuditLog.countDocuments({
      event_type: 'LOGISTICS_DELIVERED',
      'payload.trip_id': tripId
    }), 1);
  });
});
