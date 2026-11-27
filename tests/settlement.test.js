require('dotenv').config();
process.env.JWT_SECRET = process.env.JWT_SECRET || 'settlement-test-only';

const { after, before, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const ForwardContract = require('../models/ForwardContract');
const InputAllocation = require('../models/InputAllocation');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const contractRouter = require('../routes/contract');
const { calculateSettlement } = require('../services/settlement.service');

const sampleContract = { harga_dasar_kg: 6487 };
const runMongoIntegration = Boolean(process.env.MONGO_URI) && process.env.SKIP_MONGO_INTEGRATION !== 'true';

it('applies the HPP floor when the spot price falls below HPP', () => {
  const result = calculateSettlement(sampleContract, [], 1000, 6000);
  assert.equal(result.harga_final_kg, 6487);
});

it('shares half of the spot-price increase above HPP', () => {
  const result = calculateSettlement(sampleContract, [], 1000, 7200);
  assert.equal(result.harga_final_kg, 6843.5);
});

it('rounds Rupiah fees with Math.round and calculates the exact net income', () => {
  const result = calculateSettlement(
    sampleContract,
    [{ jumlah_rp: 1000000 }],
    1000,
    7200
  );

  assert.deepEqual(result, {
    settlement_mode: 'normal',
    tonase_aktual_kg: 1000,
    harga_spot_kg: 7200,
    harga_final_kg: 6843.5,
    gross_revenue_rp: 6843500,
    total_input_rp: 1000000,
    input_repaid_rp: 1000000,
    rollover_pokok_input_rp: 0,
    rollover_kuota_kg: 0,
    rollover_interest_rp: 0,
    total_deduction_rp: 1171088,
    platform_fee_rp: 102653,
    kopdes_fee_rp: 68435,
    net_income_petani_rp: 5672412
  });
});

it('prioritizes input principal and rolls partial-harvest balances forward without interest', () => {
  const result = calculateSettlement(
    { harga_dasar_kg: 6487, kuota_ton: 30 },
    [{ jumlah_rp: 1000000 }],
    10,
    6000,
    'gagal_panen_parsial'
  );

  assert.equal(result.gross_revenue_rp, 64870);
  assert.equal(result.input_repaid_rp, 64870);
  assert.equal(result.rollover_pokok_input_rp, 935130);
  assert.equal(result.platform_fee_rp, 0);
  assert.equal(result.kopdes_fee_rp, 0);
  assert.equal(result.net_income_petani_rp, 0);
  assert.equal(result.rollover_kuota_kg, 29990);
  assert.equal(result.rollover_interest_rp, 0);
});

describe('POST /api/contracts/:id/settlement MongoDB integration', { skip: !runMongoIntegration }, () => {
  let server;
  let baseUrl;
  let kopdes;
  let pabrik;
  let petani;
  let petaniKedua;
  let contract;
  let partialContract;
  let testEmailPrefix;

  before(async () => {
    await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 10000 });
    await Promise.all([ForwardContract.init(), InputAllocation.init()]);

    testEmailPrefix = `settlement-${crypto.randomUUID()}`;
    [kopdes, pabrik, petani, petaniKedua] = await User.create([
      {
        nama: 'Settlement Test Kopdes',
        email: `${testEmailPrefix}-kopdes@integration.test`,
        password: 'settlement-test',
        role: 'kud',
        no_hp: `${testEmailPrefix}-k`,
        workspace_id: 'KOPDES_LAWALLU'
      },
      {
        nama: 'Settlement Test Pabrik',
        email: `${testEmailPrefix}-pabrik@integration.test`,
        password: 'settlement-test',
        role: 'pabrik',
        no_hp: `${testEmailPrefix}-p`,
        workspace_id: 'KOPDES_LAWALLU'
      },
      {
        nama: 'Settlement Test Petani',
        email: `${testEmailPrefix}-petani@integration.test`,
        password: 'settlement-test',
        role: 'petani',
        no_hp: `${testEmailPrefix}-f`,
        workspace_id: 'KOPDES_LAWALLU'
      },
      {
        nama: 'Settlement Test Petani Kedua',
        email: `${testEmailPrefix}-petani-2@integration.test`,
        password: 'settlement-test',
        role: 'petani',
        no_hp: `${testEmailPrefix}-f2`,
        workspace_id: 'KOPDES_LAWALLU'
      }
    ]);

    contract = await ForwardContract.create({
      workspace_id: 'KOPDES_LAWALLU',
      nomor_kontrak: `FC-TEST-${crypto.randomUUID()}`,
      kopdes_id: kopdes._id,
      pabrik_id: pabrik._id,
      harga_dasar_kg: 6487,
      dp_amount_rp: 2000000,
      status: 'input_allocated'
    });
    partialContract = await ForwardContract.create({
      workspace_id: 'KOPDES_LAWALLU',
      nomor_kontrak: `FC-TEST-${crypto.randomUUID()}`,
      kopdes_id: kopdes._id,
      pabrik_id: pabrik._id,
      harga_dasar_kg: 6487,
      kuota_ton: 30,
      dp_amount_rp: 2000000,
      status: 'in_progress'
    });
    await InputAllocation.create({
      workspace_id: 'KOPDES_LAWALLU',
      contract_id: contract._id,
      petani_id: petani._id,
      jenis: 'saprotan_pupuk',
      jumlah_rp: 600000,
      kuantitas_fisik: 100,
      satuan: 'kg',
      status: 'delivered'
    });
    await InputAllocation.create({
      workspace_id: 'KOPDES_LAWALLU',
      contract_id: contract._id,
      petani_id: petaniKedua._id,
      jenis: 'saprotan_benih',
      jumlah_rp: 400000,
      kuantitas_fisik: 20,
      satuan: 'kg',
      status: 'allocated'
    });
    await InputAllocation.create({
      workspace_id: 'KOPDES_LAWALLU',
      contract_id: partialContract._id,
      petani_id: petani._id,
      jenis: 'saprotan_pupuk',
      jumlah_rp: 1000000,
      kuantitas_fisik: 100,
      satuan: 'kg',
      status: 'allocated'
    });

    const app = express();
    app.use(express.json());
    app.use('/api/contracts', contractRouter);
    server = await new Promise((resolve, reject) => {
      const listeningServer = app.listen(0, '127.0.0.1', () => resolve(listeningServer));
      listeningServer.once('error', reject);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    try {
      if (mongoose.connection.readyState === 1) {
        if (contract) {
          await InputAllocation.deleteMany({ contract_id: contract._id });
          await ForwardContract.deleteOne({ _id: contract._id });
        }
        if (partialContract) {
          await InputAllocation.deleteMany({ contract_id: partialContract._id });
          await ForwardContract.deleteOne({ _id: partialContract._id });
        }
        if (testEmailPrefix) {
          await User.deleteMany({
            email: { $regex: `^${testEmailPrefix}-(kopdes|pabrik|petani(-2)?)@integration\\.test$` }
          });
        }
      }
    } finally {
      if (server && server.listening) {
        await new Promise(resolve => server.close(resolve));
      }
      await mongoose.disconnect();
    }
  });

  it('settles once, updates farmer portfolio, and safely replays an idempotent request', async (t) => {
    const kudToken = jwt.sign({
      id: String(kopdes._id),
      role: 'kud',
      workspace_id: 'KOPDES_LAWALLU'
    }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const pabrikToken = jwt.sign({
      id: String(pabrik._id),
      role: 'pabrik',
      workspace_id: 'KOPDES_LAWALLU'
    }, process.env.JWT_SECRET, { expiresIn: '1h' });

    const body = {
      tonase_timbangan_aktual_kg: 1000,
      harga_spot_panen_kg: 7200,
      tonase_per_petani: [
        { petani_id: String(petani._id), tonase_aktual_kg: 700 },
        { petani_id: String(petaniKedua._id), tonase_aktual_kg: 300 }
      ],
      idempotency_key: crypto.randomUUID()
    };
    const deniedResponse = await fetch(`${baseUrl}/api/contracts/${contract._id}/settlement`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${kudToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });
    assert.equal(deniedResponse.status, 403);

    const response = await fetch(`${baseUrl}/api/contracts/${contract._id}/settlement`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${pabrikToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });

    assert.equal(response.status, 200);
    const responseBody = await response.json();
    assert.equal(responseBody.status, 'settled');
    assert.equal(responseBody.settlement.net_income_petani_rp, 5672412);
    assert.equal(responseBody.settlement.platform_fee_rp, 102653);
    assert.equal(responseBody.settlement.mae_tonase, 14000);
    assert.equal(await InputAllocation.countDocuments({
      contract_id: contract._id,
      status: 'settled'
    }), 2);
    assert.ok(await AuditLog.findOne({
      event_type: 'CONTRACT_SETTLED',
      'payload.contract_id': String(contract._id)
    }));

    const farmerAfterSettlement = await User.findById(petani._id).lean();
    assert.equal(farmerAfterSettlement.riwayat_panen.length, 1);
    assert.equal(farmerAfterSettlement.riwayat_panen[0].tonase_aktual_kg, 700);
    assert.equal(farmerAfterSettlement.riwayat_panen[0].status_terpenuhi, true);
    assert.equal(farmerAfterSettlement.catatan_keuangan[0].nominal, 600000);
    assert.equal(farmerAfterSettlement.catatan_keuangan[0].status_lunas, true);
    assert.equal(farmerAfterSettlement.lyri_terakhir.breakdown.portofolio, 90);
    const secondFarmerAfterSettlement = await User.findById(petaniKedua._id).lean();
    assert.equal(secondFarmerAfterSettlement.riwayat_panen[0].tonase_aktual_kg, 300);
    assert.equal(secondFarmerAfterSettlement.catatan_keuangan[0].nominal, 400000);

    const replayResponse = await fetch(`${baseUrl}/api/contracts/${contract._id}/settlement`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${pabrikToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });
    assert.equal(replayResponse.status, 200);
    assert.equal((await replayResponse.json()).idempotent, true);
    assert.equal(await AuditLog.countDocuments({
      event_type: 'CONTRACT_SETTLED',
      'payload.contract_id': String(contract._id)
    }), 1);
    assert.equal((await User.findById(petani._id).lean()).riwayat_panen.length, 1);
    t.diagnostic(`Settlement endpoint JSON: ${JSON.stringify(responseBody)}`);
  });

  it('records partial-harvest rollover and zero interest in settlement and ledger', async () => {
    const token = jwt.sign({
      id: String(pabrik._id),
      role: 'pabrik',
      workspace_id: 'KOPDES_LAWALLU'
    }, process.env.JWT_SECRET, { expiresIn: '1h' });

    const response = await fetch(`${baseUrl}/api/contracts/${partialContract._id}/settlement`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        tonase_timbangan_aktual_kg: 10,
        harga_spot_panen_kg: 6000,
        gagal_panen_parsial: true,
        idempotency_key: crypto.randomUUID()
      })
    });

    assert.equal(response.status, 200);
    const responseBody = await response.json();
    assert.equal(responseBody.settlement.rollover_kuota_kg, 29990);
    assert.equal(responseBody.settlement.rollover_pokok_input_rp, 935130);
    assert.equal(responseBody.settlement.rollover_interest_rp, 0);
    const contractAfter = await ForwardContract.findById(partialContract._id).lean();
    assert.equal(contractAfter.rollover_kuota_kg, 29990);
    const farmerAfterSettlement = await User.findById(petani._id).lean();
    assert.equal(farmerAfterSettlement.riwayat_panen.length, 2);
    assert.equal(farmerAfterSettlement.riwayat_panen[1].tonase_aktual_kg, 10);
    assert.equal(farmerAfterSettlement.catatan_keuangan[1].status_lunas, false);
    const audit = await AuditLog.findOne({
      event_type: 'CONTRACT_SETTLED',
      'payload.contract_id': String(partialContract._id)
    }).lean();
    assert.equal(audit.payload.rollover_interest_rp, 0);
  });
});
