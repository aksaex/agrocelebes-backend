require('dotenv').config();
process.env.JWT_SECRET = process.env.JWT_SECRET || 'jurnal-security-test-only';

const { after, before, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const Jurnal = require('../models/Jurnal');
const JurnalTani = require('../models/JurnalTani');
const Escrow = require('../models/Escrow');
const User = require('../models/User');
const jurnalRouter = require('../routes/jurnal');
const escrowRouter = require('../routes/escrow');
const jurnalTaniRouter = require('../routes/jurnalTani');
const userRouter = require('../routes/user');

const runMongoIntegration = Boolean(process.env.MONGO_URI) && process.env.SKIP_MONGO_INTEGRATION !== 'true';

describe('Journal ownership and offline idempotency integration', { skip: !runMongoIntegration }, () => {
  let server;
  let baseUrl;
  let farmerA;
  let farmerB;
  let ownerJournal;
  let farmerEscrow;
  let testPrefix;

  const tokenFor = user => jwt.sign({
    id: String(user._id),
    role: user.role,
    workspace_id: user.workspace_id
  }, process.env.JWT_SECRET, { expiresIn: '1h' });

  const headersFor = user => ({
    Authorization: `Bearer ${tokenFor(user)}`,
    'Content-Type': 'application/json'
  });

  before(async () => {
    await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 10000 });
    await Jurnal.init();
    await JurnalTani.init();

    testPrefix = `jurnal-security-${crypto.randomUUID()}`;
    [farmerA, farmerB] = await User.create([
      {
        nama: 'Journal Owner A',
        email: `${testPrefix}-a@integration.test`,
        password: 'jurnal-security-test',
        role: 'petani',
        no_hp: `${testPrefix}-a`,
        workspace_id: 'KOPDES_LAWALLU'
      },
      {
        nama: 'Journal Owner B',
        email: `${testPrefix}-b@integration.test`,
        password: 'jurnal-security-test',
        role: 'petani',
        no_hp: `${testPrefix}-b`,
        workspace_id: 'KOPDES_LAWALLU'
      }
    ]);

    ownerJournal = await Jurnal.create({
      workspace_id: 'KOPDES_LAWALLU',
      petani_id: farmerB._id,
      tipe: 'kas',
      tanggal: '2026-11-27',
      deskripsi: 'Private journal entry',
      nominal: 2500
    });
    farmerEscrow = await Escrow.create({
      workspace_id: 'KOPDES_LAWALLU',
      petani_id: farmerA._id,
      komoditas: 'Gabah',
      tonase: 1,
      nilai_kontrak: 6487000
    });

    const app = express();
    app.use(express.json());
    app.use('/api/jurnal', jurnalRouter);
    app.use('/api/escrow', escrowRouter);
    app.use('/api/jurnal-tani/:id', jurnalTaniRouter);
    app.use('/api/user', userRouter);
    server = await new Promise((resolve, reject) => {
      const listeningServer = app.listen(0, '127.0.0.1', () => resolve(listeningServer));
      listeningServer.once('error', reject);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    try {
      if (mongoose.connection.readyState === 1) {
        await Jurnal.deleteMany({ petani_id: { $in: [farmerA?._id, farmerB?._id].filter(Boolean) } });
        await JurnalTani.deleteMany({ petani_id: { $in: [farmerA?._id, farmerB?._id].filter(Boolean) } });
        if (farmerEscrow) await Escrow.deleteOne({ _id: farmerEscrow._id });
        await User.deleteMany({ _id: { $in: [farmerA?._id, farmerB?._id].filter(Boolean) } });
      }
    } finally {
      if (server && server.listening) await new Promise(resolve => server.close(resolve));
      await mongoose.disconnect();
    }
  });

  it('prevents one farmer from changing or deleting another farmer journal in the same workspace', async () => {
    const updateResponse = await fetch(`${baseUrl}/api/jurnal/${ownerJournal._id}`, {
      method: 'PUT',
      headers: headersFor(farmerA),
      body: JSON.stringify({ deskripsi: 'Unauthorized overwrite' })
    });
    assert.equal(updateResponse.status, 404);

    const deleteResponse = await fetch(`${baseUrl}/api/jurnal/${ownerJournal._id}`, {
      method: 'DELETE',
      headers: headersFor(farmerA)
    });
    assert.equal(deleteResponse.status, 404);
    assert.equal((await Jurnal.findById(ownerJournal._id)).deskripsi, 'Private journal entry');
  });

  it('returns the original journal for a repeated idempotency key without creating duplicates', async () => {
    const idempotencyKey = crypto.randomUUID();
    const payload = {
      idempotency_key: idempotencyKey,
      tipe: 'kas',
      tanggal: '2026-11-27',
      deskripsi: 'Offline expense',
      nominal: 4000
    };

    const first = await fetch(`${baseUrl}/api/jurnal`, {
      method: 'POST',
      headers: headersFor(farmerA),
      body: JSON.stringify(payload)
    });
    const firstBody = await first.json();
    assert.equal(first.status, 201);

    const retry = await fetch(`${baseUrl}/api/jurnal`, {
      method: 'POST',
      headers: headersFor(farmerA),
      body: JSON.stringify({ ...payload, deskripsi: 'retry with changed description' })
    });
    const retryBody = await retry.json();
    assert.equal(retry.status, 200);
    assert.equal(String(retryBody._id), String(firstBody._id));
    assert.equal(await Jurnal.countDocuments({
      workspace_id: farmerA.workspace_id,
      petani_id: farmerA._id,
      idempotency_key: idempotencyKey
    }), 1);
  });

  it('applies geotag coordinates only once for a repeated idempotency key', async () => {
    const idempotencyKey = crypto.randomUUID();
    const sendGeotag = coordinates => fetch(`${baseUrl}/api/user/geotag`, {
      method: 'POST',
      headers: headersFor(farmerA),
      body: JSON.stringify({ ...coordinates, idempotency_key: idempotencyKey })
    });

    assert.equal((await sendGeotag({ lat: -4.5, lng: 120.3 })).status, 200);
    assert.equal((await sendGeotag({ lat: -5.5, lng: 121.3 })).status, 200);
    const stored = await User.findById(farmerA._id).lean();
    assert.equal(stored.koordinat_lokasi.lat, -4.5);
    assert.equal(stored.koordinat_lokasi.lng, 120.3);
  });

  it('records GAP activity once and exposes the escrow and alias endpoints', async () => {
    const idempotencyKey = crypto.randomUUID();
    const payload = {
      aktivitas: 'Penyemprotan Hama',
      catatan: 'Penyemprotan pengendalian hama',
      foto_bukti: 'https://example.test/gap.jpg',
      idempotency_key: idempotencyKey
    };
    const endpoint = `${baseUrl}/api/escrow/${farmerEscrow._id}/jurnal`;
    const first = await fetch(endpoint, {
      method: 'POST',
      headers: headersFor(farmerA),
      body: JSON.stringify(payload)
    });
    const firstBody = await first.json();
    assert.equal(first.status, 201);
    assert.equal(firstBody.jenis_aktivitas, 'Pestisida');

    const retry = await fetch(endpoint, {
      method: 'POST',
      headers: headersFor(farmerA),
      body: JSON.stringify({ ...payload, catatan: 'Retry' })
    });
    const retryBody = await retry.json();
    assert.equal(retry.status, 200);
    assert.equal(String(retryBody._id), String(firstBody._id));
    assert.equal(await JurnalTani.countDocuments({ idempotency_key: idempotencyKey }), 1);

    const alias = await fetch(`${baseUrl}/api/jurnal-tani/${farmerEscrow._id}`, {
      headers: headersFor(farmerA)
    });
    const aliasBody = await alias.json();
    assert.equal(alias.status, 200);
    assert.equal(aliasBody.length, 1);
    assert.equal(aliasBody[0].catatan, 'Penyemprotan pengendalian hama');
  });
});
