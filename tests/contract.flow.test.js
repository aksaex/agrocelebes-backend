require('dotenv').config();
process.env.JWT_SECRET = process.env.JWT_SECRET || 'contract-flow-test-only';

const { after, before, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');
const ForwardContract = require('../models/ForwardContract');
const InputAllocation = require('../models/InputAllocation');
const AuditLog = require('../models/AuditLog');
const contractRouter = require('../routes/contract');
const kiosRouter = require('../routes/kios');
const runMongoIntegration = Boolean(process.env.MONGO_URI) && process.env.SKIP_MONGO_INTEGRATION !== 'true';

describe('Forward contract and closed-loop input flow', { skip: !runMongoIntegration }, () => {
  const workspaceId = 'KOPDES_LAWALLU';
  const otherWorkspaceId = 'KOPDES_TEST_B';
  let server;
  let baseUrl;
  let pabrik;
  let kopdes;
  let otherKopdes;
  let petani;
  let contractId;
  let startIndex;
  let testPrefix;

  const authorization = (user, workspace = user.workspace_id) => `Bearer ${jwt.sign({
    id: String(user._id),
    role: user.role,
    workspace_id: workspace
  }, process.env.JWT_SECRET, { expiresIn: '1h' })}`;

  const request = (path, user, options = {}) => fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      Authorization: authorization(user),
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  });

  before(async () => {
    await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 10000 });
    await Promise.all([ForwardContract.init(), InputAllocation.init()]);

    testPrefix = crypto.randomUUID();
    const phone = role => `${testPrefix}-${role}`;
    [pabrik, kopdes, otherKopdes, petani] = await User.create([
      {
        nama: 'Flow Test Pabrik',
        email: `flow-pabrik-${testPrefix}@integration.test`,
        password: 'integration-test',
        role: 'pabrik',
        no_hp: phone('pabrik'),
        workspace_id: workspaceId
      },
      {
        nama: 'Flow Test Kopdes',
        email: `flow-kopdes-${testPrefix}@integration.test`,
        password: 'integration-test',
        role: 'kud',
        no_hp: phone('kopdes'),
        workspace_id: workspaceId
      },
      {
        nama: 'Other Workspace Kopdes',
        email: `flow-other-${testPrefix}@integration.test`,
        password: 'integration-test',
        role: 'kud',
        no_hp: phone('other'),
        workspace_id: otherWorkspaceId
      },
      {
        nama: 'Flow Test Petani',
        email: `flow-petani-${testPrefix}@integration.test`,
        password: 'integration-test',
        no_hp: phone('petani'),
        role: 'petani',
        workspace_id: workspaceId
      }
    ]);

    const latestLog = await AuditLog.findOne().sort({ chain_index: -1 }).lean();
    startIndex = latestLog ? latestLog.chain_index + 1 : 0;

    const app = express();
    app.use(express.json());
    app.use('/api/contracts', contractRouter);
    app.use('/api/kios', kiosRouter);
    server = await new Promise((resolve, reject) => {
      const listeningServer = app.listen(0, '127.0.0.1', () => resolve(listeningServer));
      listeningServer.once('error', reject);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    try {
      if (mongoose.connection.readyState === 1) {
        const contracts = pabrik
          ? await ForwardContract.find({ pabrik_id: pabrik._id }).select('_id').lean()
          : [];
        const contractIds = contracts.map(contract => contract._id);
        const stringContractIds = contractIds.map(String);
        await AuditLog.deleteMany({ 'payload.contract_id': { $in: stringContractIds } });
        if (contractIds.length) {
          await InputAllocation.deleteMany({ contract_id: { $in: contractIds } });
          await ForwardContract.deleteMany({ _id: { $in: contractIds } });
        }
        if (testPrefix) {
          await User.deleteMany({ email: { $regex: `^flow-.*-${testPrefix}@integration\\.test$` } });
        }
        if (otherKopdes) await User.deleteOne({ _id: otherKopdes._id });
      }
    } finally {
      if (server && server.listening) {
        await new Promise(resolve => server.close(resolve));
      }
      await mongoose.disconnect();
    }
  });

  it('creates, funds, allocates, verifies, and delivers inputs with a continuous audit chain', async (t) => {
    const createResponse = await request('/api/contracts', pabrik, {
      method: 'POST',
      body: JSON.stringify({
        kopdes_id: String(kopdes._id),
        kuota_ton: 30,
        harga_dasar_kg: 6487,
        dp_amount_rp: 32435000,
        luas_inti_ha: 5.5,
        luas_buffer_ha: 1.5
      })
    });
    assert.equal(createResponse.status, 201);
    const created = (await createResponse.json()).contract;
    contractId = created._id;
    assert.match(created.nomor_kontrak, /^FC-\d{6}-\d{4,}$/);
    assert.equal(created.status, 'draft');

    const createLog = await AuditLog.findOne({
      event_type: 'CONTRACT_CREATED',
      'payload.contract_id': String(contractId)
    }).lean();
    assert.ok(createLog);

    const uploadResponse = await request(`/api/contracts/${contractId}/upload-dp-proof`, kopdes, {
      method: 'PUT',
      body: JSON.stringify({ dp_proof_url: 'https://example.test/dp-proof.jpg' })
    });
    assert.equal(uploadResponse.status, 200);
    assert.equal((await uploadResponse.json()).contract.status, 'dp_uploaded');
    assert.ok(await AuditLog.findOne({
      event_type: 'DP_PROOF_UPLOADED',
      'payload.contract_id': String(contractId)
    }));

    const allocationResponse = await request(`/api/contracts/${contractId}/allocate`, kopdes, {
      method: 'POST',
      body: JSON.stringify({
        allocations: [
          {
            petani_id: String(petani._id),
            jenis: 'saprotan_pupuk',
            jumlah_rp: 20000000,
            kuantitas_fisik: 500,
            satuan: 'kg'
          },
          {
            petani_id: String(petani._id),
            jenis: 'talangan_upah',
            jumlah_rp: 5000000,
            kuantitas_fisik: 40,
            satuan: 'jam'
          }
        ]
      })
    });
    assert.equal(allocationResponse.status, 201);
    const allocationResult = await allocationResponse.json();
    assert.equal(allocationResult.allocations.length, 2);
    assert.ok(allocationResult.allocations.every(allocation => allocation.status === 'allocated'));

    const contractAfterAllocation = await ForwardContract.findById(contractId).lean();
    assert.equal(contractAfterAllocation.status, 'dp_uploaded');
    assert.equal(contractAfterAllocation.total_alokasi_pupuk_rp, 20000000);
    assert.equal(contractAfterAllocation.total_alokasi_upah_rp, 5000000);
    assert.equal(await AuditLog.countDocuments({
      event_type: 'INPUT_ALLOCATED',
      'payload.contract_id': String(contractId)
    }), 2);

    const farmerAllocationsBefore = await request('/api/contracts/petani/my-allocations', petani);
    assert.equal(farmerAllocationsBefore.status, 200);
    const farmerAllocations = await farmerAllocationsBefore.json();
    assert.equal(farmerAllocations.length, 2);
    const wageAllocation = farmerAllocations.find(allocation => allocation.jenis === 'talangan_upah');
    assert.equal(wageAllocation.status, 'allocated');
    assert.equal(wageAllocation.contract_id.nomor_kontrak, created.nomor_kontrak);

    const disburseWageResponse = await request(
      `/api/contracts/${contractId}/allocations/${wageAllocation._id}/disburse-wage`,
      kopdes,
      {
        method: 'PUT',
        body: JSON.stringify({
          delivery_proof_url: 'https://example.test/wage-proof.jpg',
          delivery_note: 'Kas kecil diserahkan kepada petani untuk pembayaran buruh.'
        })
      }
    );
    assert.equal(disburseWageResponse.status, 200);
    assert.equal((await disburseWageResponse.json()).allocation.status, 'delivered');
    assert.ok(await AuditLog.findOne({
      event_type: 'WAGE_DISBURSED',
      'payload.contract_id': String(contractId)
    }));

    const overAllocationResponse = await request(`/api/contracts/${contractId}/allocate`, kopdes, {
      method: 'POST',
      body: JSON.stringify({
        allocations: [{
          petani_id: String(petani._id),
          jenis: 'saprotan_pupuk',
          jumlah_rp: 8000000,
          kuantitas_fisik: 100,
          satuan: 'kg'
        }]
      })
    });
    assert.equal(overAllocationResponse.status, 400);
    assert.equal(await InputAllocation.countDocuments({ contract_id: contractId }), 2);

    const verifyResponse = await request(`/api/contracts/${contractId}/verify-dp`, pabrik, {
      method: 'PUT'
    });
    assert.equal(verifyResponse.status, 200);
    assert.equal((await verifyResponse.json()).contract.status, 'input_allocated');
    assert.ok(await AuditLog.findOne({
      event_type: 'DP_VERIFIED',
      'payload.contract_id': String(contractId)
    }));

    const pendingResponse = await request('/api/kios/pending', kopdes);
    assert.equal(pendingResponse.status, 200);
    const pendingAllocations = await pendingResponse.json();
    const fertilizerAllocation = pendingAllocations.find(
      allocation => allocation._id === String(allocationResult.allocations[0]._id)
    );
    assert.ok(fertilizerAllocation);

    const deliveryResponse = await request('/api/kios/deliver', kopdes, {
      method: 'POST',
      body: JSON.stringify({
        allocation_id: fertilizerAllocation._id,
        delivery_proof_url: 'https://example.test/delivery-proof.jpg',
        delivery_note: 'Pupuk diterima petani.'
      })
    });
    assert.equal(deliveryResponse.status, 200);
    assert.equal((await deliveryResponse.json()).allocation.status, 'delivered');
    assert.ok(await AuditLog.findOne({
      event_type: 'INPUT_DELIVERED',
      'payload.contract_id': String(contractId)
    }));

    const foreignRead = await request(`/api/contracts/${contractId}`, otherKopdes);
    assert.equal(foreignRead.status, 404);

    const contractLogs = await AuditLog.find({
      'payload.contract_id': String(contractId)
    }).sort({ chain_index: 1 }).lean();
    assert.deepEqual(contractLogs.map(log => log.event_type), [
      'CONTRACT_CREATED',
      'DP_PROOF_UPLOADED',
      'INPUT_ALLOCATED',
      'INPUT_ALLOCATED',
      'WAGE_DISBURSED',
      'DP_VERIFIED',
      'INPUT_DELIVERED'
    ]);
    assert.deepEqual(
      contractLogs.map(log => log.chain_index),
      contractLogs.map((_, index) => startIndex + index)
    );
    const previousLog = startIndex === 0
      ? null
      : await AuditLog.findOne({ chain_index: startIndex - 1 }).lean();
    assert.equal(
      contractLogs[0].previous_hash,
      previousLog ? previousLog.signature_sha256 : 'GENESIS'
    );
    assert.ok(contractLogs.every(log => log.signature_sha256 && log.payload_hash));
    for (let index = 1; index < contractLogs.length; index += 1) {
      assert.equal(contractLogs[index].previous_hash, contractLogs[index - 1].signature_sha256);
    }
    const chainSummary = contractLogs
      .map(log => `${log.event_type}=${log.chain_index}`)
      .join(', ');
    t.diagnostic(`Contract audit indexes: ${chainSummary}`);
  });
});
