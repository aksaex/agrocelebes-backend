const express = require('express');
const mongoose = require('mongoose');
const ForwardContract = require('../models/ForwardContract');
const InputAllocation = require('../models/InputAllocation');
const User = require('../models/User');
const ledger = require('../services/ledger.service');
const { calculateSettlement } = require('../services/settlement.service');
const { hitungLYRI } = require('../services/lyri.service');
const { nextForwardContractNumber } = require('../services/forwardContractNumber.service');
const { verifikasiToken, authorizeRoles } = require('../middleware/authMiddleware');
const tenantContext = require('../middleware/tenantContext');
const { workspaceFilter } = require('../utils/workspace');
const { KUD_ROLE_VALUES } = require('../utils/roles');
const { hitungSkorPortofolio } = require('../utils/portfolioScore');

const router = express.Router();
const VALID_ALLOCATION_TYPES = ['saprotan_pupuk', 'saprotan_benih', 'talangan_upah'];
const VALID_UNITS = ['kg', 'jam', 'karung', 'liter'];
const FERTILIZER_TYPES = ['saprotan_pupuk', 'saprotan_benih'];

function topologySupportsTransactions() {
  if (mongoose.connection.readyState !== 1) return false;
  const topology = mongoose.connection.getClient().topology;
  const type = topology && topology.description && topology.description.type;
  return type === 'ReplicaSetWithPrimary' || type === 'Sharded';
}

async function withOptionalTransaction(operation) {
  if (!topologySupportsTransactions()) {
    return operation(null);
  }

  const session = await mongoose.connection.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await operation(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

function queryWithSession(query, session) {
  return session ? query.session(session) : query;
}

function isValidProofUrl(value) {
  if (typeof value !== 'string' || value.trim() === '') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function isDuplicateContractNumber(error) {
  if (error.code !== 11000) return false;
  if (error.keyPattern) {
    return Object.prototype.hasOwnProperty.call(error.keyPattern, 'nomor_kontrak');
  }
  if (error.keyValue) {
    return Object.prototype.hasOwnProperty.call(error.keyValue, 'nomor_kontrak');
  }
  return typeof error.message === 'string' && error.message.includes('nomor_kontrak');
}

async function createContractWithAudit(data, actorId) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await withOptionalTransaction(async session => {
        const nomorKontrak = await nextForwardContractNumber();
        const [contract] = await ForwardContract.create(
          [{ ...data, nomor_kontrak: nomorKontrak }],
          session ? { session } : undefined
        );

        await ledger.appendAuditLog({
          eventType: 'CONTRACT_CREATED',
          payload: {
            contract_id: String(contract._id),
            nomor_kontrak: contract.nomor_kontrak,
            kopdes_id: String(contract.kopdes_id),
            pabrik_id: String(contract.pabrik_id),
            dp_amount_rp: contract.dp_amount_rp
          },
          actorId,
          workspaceId: contract.workspace_id,
          session
        });

        return contract;
      });
    } catch (error) {
      if (!isDuplicateContractNumber(error) || attempt === 3) {
        throw error;
      }
    }
  }

  throw new Error('Forward contract could not be created.');
}

function contractPopulation(req) {
  const match = req.isAdmin ? {} : { workspace_id: req.workspaceId };
  return [
    { path: 'kopdes_id', select: 'nama role nama_perusahaan', match },
    { path: 'pabrik_id', select: 'nama role nama_perusahaan', match }
  ];
}

router.post('/', verifikasiToken, tenantContext, authorizeRoles('pabrik'), async (req, res) => {
  try {
    const {
      kopdes_id: kopdesId,
      kuota_ton: kuotaTon,
      harga_dasar_kg: hargaDasarKg,
      dp_amount_rp: dpAmountRp,
      luas_inti_ha: luasIntiHa,
      luas_buffer_ha: luasBufferHa
    } = req.body;

    if (
      !mongoose.isValidObjectId(kopdesId) ||
      !Number.isFinite(Number(dpAmountRp)) ||
      Number(dpAmountRp) <= 0 ||
      (kuotaTon !== undefined && (!Number.isFinite(Number(kuotaTon)) || Number(kuotaTon) <= 0)) ||
      (hargaDasarKg !== undefined && (!Number.isFinite(Number(hargaDasarKg)) || Number(hargaDasarKg) <= 0)) ||
      !Number.isFinite(Number(luasIntiHa)) ||
      Number(luasIntiHa) < 0 ||
      !Number.isFinite(Number(luasBufferHa)) ||
      Number(luasBufferHa) < 0
    ) {
      return res.status(400).json({ pesan: 'Data kontrak atau nilai DP tidak valid.' });
    }

    const kopdes = await User.findOne(workspaceFilter(req, {
      _id: kopdesId,
      role: { $in: KUD_ROLE_VALUES }
    })).select('_id');
    if (!kopdes) {
      return res.status(404).json({ pesan: 'Kopdes tidak ditemukan di workspace ini.' });
    }

    const contract = await createContractWithAudit({
      workspace_id: req.workspaceId,
      kopdes_id: kopdes._id,
      pabrik_id: req.user.id,
      ...(kuotaTon !== undefined ? { kuota_ton: Number(kuotaTon) } : {}),
      ...(hargaDasarKg !== undefined ? { harga_dasar_kg: Number(hargaDasarKg) } : {}),
      dp_amount_rp: Number(dpAmountRp),
      luas_inti_ha: Number(luasIntiHa),
      luas_buffer_ha: Number(luasBufferHa),
      status: 'draft'
    }, req.user.id);

    res.status(201).json({ contract });
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal membuat kontrak maju.', error: error.message });
  }
});

router.get('/', verifikasiToken, tenantContext, authorizeRoles('pabrik', 'kud', 'admin'), async (req, res) => {
  try {
    const contracts = await ForwardContract.find(workspaceFilter(req))
      .populate(contractPopulation(req))
      .sort({ createdAt: -1 })
      .lean();
    const contractIds = contracts.map(contract => contract._id);
    const allocationCounts = contractIds.length
      ? await InputAllocation.aggregate([
        { $match: workspaceFilter(req, { contract_id: { $in: contractIds }, status: { $ne: 'cancelled' } }) },
        { $group: { _id: '$contract_id', count: { $sum: 1 } } }
      ])
      : [];
    const countByContract = new Map(allocationCounts.map(row => [String(row._id), row.count]));
    res.json(contracts.map(contract => ({
      ...contract,
      allocation_count: countByContract.get(String(contract._id)) || 0
    })));
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal mengambil daftar kontrak.', error: error.message });
  }
});

router.get('/:id', verifikasiToken, tenantContext, authorizeRoles('pabrik', 'kud', 'admin'), async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ pesan: 'ID kontrak tidak valid.' });
    }
    const contract = await ForwardContract.findOne(
      workspaceFilter(req, { _id: req.params.id })
    ).populate(contractPopulation(req)).lean();
    if (!contract) return res.status(404).json({ pesan: 'Kontrak tidak ditemukan.' });
    res.json(contract);
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal mengambil kontrak.', error: error.message });
  }
});

router.put('/:id/upload-dp-proof', verifikasiToken, tenantContext, authorizeRoles('kud'), async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ pesan: 'ID kontrak tidak valid.' });
    }
    if (!isValidProofUrl(req.body.dp_proof_url)) {
      return res.status(400).json({ pesan: 'URL bukti DP tidak valid.' });
    }

    const result = await withOptionalTransaction(async session => {
      const contract = await queryWithSession(ForwardContract.findOne(workspaceFilter(req, {
        _id: req.params.id,
        kopdes_id: req.user.id
      })), session);
      if (!contract) return { status: 404 };
      if (contract.status !== 'draft') return { status: 409 };

      contract.status = 'dp_uploaded';
      contract.dp_proof_url = req.body.dp_proof_url.trim();
      contract.dp_uploaded_at = new Date();
      await contract.save(session ? { session } : undefined);

      await ledger.appendAuditLog({
        eventType: 'DP_PROOF_UPLOADED',
        payload: {
          contract_id: String(contract._id),
          nomor_kontrak: contract.nomor_kontrak,
          dp_proof_url: contract.dp_proof_url
        },
        actorId: req.user.id,
        workspaceId: contract.workspace_id,
        session
      });
      return { contract };
    });

    if (result.status === 404) return res.status(404).json({ pesan: 'Kontrak tidak ditemukan.' });
    if (result.status === 409) return res.status(409).json({ pesan: 'Kontrak tidak berada pada status draft.' });
    res.json({ contract: result.contract });
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal mengunggah bukti DP.', error: error.message });
  }
});

router.put('/:id/verify-dp', verifikasiToken, tenantContext, authorizeRoles('admin', 'pabrik'), async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ pesan: 'ID kontrak tidak valid.' });
    }

    const filter = { _id: req.params.id };
    if (!req.isAdmin) filter.pabrik_id = req.user.id;

    const result = await withOptionalTransaction(async session => {
      const contract = await queryWithSession(ForwardContract.findOne(workspaceFilter(req, filter)), session);
      if (!contract) return { status: 404 };
      if (contract.status !== 'dp_uploaded') return { status: 409 };

      const allocations = await queryWithSession(InputAllocation.find(workspaceFilter(req, {
        contract_id: contract._id,
        status: { $ne: 'cancelled' }
      })), session);
      if (allocations.length === 0) return { status: 400 };

      const allocatedTotal = allocations.reduce((sum, allocation) => sum + allocation.jumlah_rp, 0);
      if (allocatedTotal > contract.dp_amount_rp) return { status: 400 };

      contract.status = 'input_allocated';
      contract.dp_verified_by = req.user.id;
      contract.dp_verified_at = new Date();
      await contract.save(session ? { session } : undefined);

      await ledger.appendAuditLog({
        eventType: 'DP_VERIFIED',
        payload: {
          contract_id: String(contract._id),
          nomor_kontrak: contract.nomor_kontrak,
          allocated_total_rp: allocatedTotal
        },
        actorId: req.user.id,
        workspaceId: contract.workspace_id,
        session
      });
      return { contract };
    });

    if (result.status === 404) return res.status(404).json({ pesan: 'Kontrak tidak ditemukan.' });
    if (result.status === 400) return res.status(400).json({ pesan: 'Alokasi input belum tersedia atau melebihi nilai DP.' });
    if (result.status === 409) return res.status(409).json({ pesan: 'Kontrak belum menunggu verifikasi DP.' });
    res.json({ contract: result.contract });
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal memverifikasi DP.', error: error.message });
  }
});

router.post('/:id/allocate', verifikasiToken, tenantContext, authorizeRoles('kud'), async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ pesan: 'ID kontrak tidak valid.' });
    }
    const { allocations } = req.body;
    if (!Array.isArray(allocations) || allocations.length === 0) {
      return res.status(400).json({ pesan: 'Daftar alokasi wajib diisi.' });
    }

    for (const allocation of allocations) {
      if (
        !allocation ||
        !mongoose.isValidObjectId(allocation.petani_id) ||
        !VALID_ALLOCATION_TYPES.includes(allocation.jenis) ||
        !Number.isFinite(Number(allocation.jumlah_rp)) ||
        Number(allocation.jumlah_rp) < 0 ||
        !VALID_UNITS.includes(allocation.satuan) ||
        (allocation.kuantitas_fisik !== undefined &&
          (!Number.isFinite(Number(allocation.kuantitas_fisik)) || Number(allocation.kuantitas_fisik) < 0))
      ) {
        return res.status(400).json({ pesan: 'Salah satu data alokasi tidak valid.' });
      }
    }

    const result = await withOptionalTransaction(async session => {
      const contract = await queryWithSession(ForwardContract.findOne(workspaceFilter(req, {
        _id: req.params.id,
        kopdes_id: req.user.id
      })), session);
      if (!contract) return { status: 404 };
      if (contract.status !== 'dp_uploaded') return { status: 409 };

      const existingAllocations = await queryWithSession(InputAllocation.find(workspaceFilter(req, {
        contract_id: contract._id,
        status: { $ne: 'cancelled' }
      })), session);
      const existingTotal = existingAllocations.reduce((sum, allocation) => sum + allocation.jumlah_rp, 0);
      const requestedTotal = allocations.reduce((sum, allocation) => sum + Number(allocation.jumlah_rp), 0);
      if (existingTotal + requestedTotal > contract.dp_amount_rp) return { status: 400 };

      const farmerIds = [...new Set(allocations.map(allocation => String(allocation.petani_id)))];
      const farmers = await queryWithSession(User.find(workspaceFilter(req, {
        _id: { $in: farmerIds },
        role: 'petani'
      })).select('_id'), session);
      if (farmers.length !== farmerIds.length) return { status: 404 };

      const documents = allocations.map(allocation => ({
        workspace_id: req.workspaceId,
        contract_id: contract._id,
        petani_id: allocation.petani_id,
        jenis: allocation.jenis,
        jumlah_rp: Number(allocation.jumlah_rp),
        kuantitas_fisik: allocation.kuantitas_fisik === undefined
          ? undefined
          : Number(allocation.kuantitas_fisik),
        satuan: allocation.satuan,
        status: 'allocated'
      }));
      const createdAllocations = await InputAllocation.insertMany(
        documents,
        session ? { session } : {}
      );

      const fertilizerTotal = allocations
        .filter(allocation => FERTILIZER_TYPES.includes(allocation.jenis))
        .reduce((sum, allocation) => sum + Number(allocation.jumlah_rp), 0);
      const wageTotal = allocations
        .filter(allocation => allocation.jenis === 'talangan_upah')
        .reduce((sum, allocation) => sum + Number(allocation.jumlah_rp), 0);

      contract.total_alokasi_pupuk_rp += fertilizerTotal;
      contract.total_alokasi_upah_rp += wageTotal;
      await contract.save(session ? { session } : undefined);

      for (let index = 0; index < createdAllocations.length; index += 1) {
        const allocation = createdAllocations[index];
        await ledger.appendAuditLog({
          eventType: 'INPUT_ALLOCATED',
          payload: {
            contract_id: String(contract._id),
            allocation_id: String(allocation._id),
            petani_id: String(allocation.petani_id),
            jenis: allocation.jenis,
            jumlah_rp: allocation.jumlah_rp,
            kuantitas_fisik: allocation.kuantitas_fisik,
            satuan: allocation.satuan
          },
          actorId: req.user.id,
          workspaceId: contract.workspace_id,
          session
        });
      }

      return { contract, allocations: createdAllocations };
    });

    if (result.status === 404) return res.status(404).json({ pesan: 'Kontrak atau petani tidak ditemukan.' });
    if (result.status === 400) return res.status(400).json({ pesan: 'Total alokasi melebihi nilai DP kontrak.' });
    if (result.status === 409) return res.status(409).json({ pesan: 'Kontrak harus berstatus dp_uploaded untuk dialokasikan.' });
    res.status(201).json(result);
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal membuat alokasi input.', error: error.message });
  }
});

router.get('/petani/my-allocations', verifikasiToken, tenantContext, authorizeRoles('petani'), async (req, res) => {
  try {
    const allocations = await InputAllocation.find(workspaceFilter(req, {
      petani_id: req.user.id,
      status: { $in: ['allocated', 'delivered', 'settled'] }
    }))
      .populate({ path: 'contract_id', select: 'nomor_kontrak komoditas status kuota_ton' })
      .sort({ createdAt: -1 })
      .lean();
    res.json(allocations);
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal mengambil alokasi modal petani.', error: error.message });
  }
});

router.put('/:id/allocations/:allocationId/disburse-wage', verifikasiToken, tenantContext, authorizeRoles('kud', 'admin'), async (req, res) => {
  const deliveryNote = typeof req.body?.delivery_note === 'string'
    ? req.body.delivery_note.trim()
    : '';
  const proofUrl = req.body?.delivery_proof_url;
  if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.allocationId)) {
    return res.status(400).json({ pesan: 'ID kontrak atau alokasi tidak valid.' });
  }
  if (!deliveryNote || deliveryNote.length > 500 || !isValidProofUrl(proofUrl)) {
    return res.status(400).json({ pesan: 'Catatan dan bukti serah kas kecil wajib valid.' });
  }

  try {
    const result = await withOptionalTransaction(async session => {
      const contractFilter = { _id: req.params.id };
      if (!req.isAdmin) contractFilter.kopdes_id = req.user.id;
      const contract = await queryWithSession(
        ForwardContract.findOne(workspaceFilter(req, contractFilter)),
        session
      );
      if (!contract) return { status: 404 };

      const allocation = await queryWithSession(InputAllocation.findOne(workspaceFilter(req, {
        _id: req.params.allocationId,
        contract_id: contract._id
      })), session);
      if (!allocation) return { status: 404 };
      if (allocation.jenis !== 'talangan_upah') return { status: 400 };
      if (allocation.status === 'delivered') return { allocation, unchanged: true };
      if (allocation.status !== 'allocated') return { status: 409 };

      allocation.status = 'delivered';
      allocation.delivered_at = new Date();
      allocation.delivered_by = req.user.id;
      allocation.delivery_note = deliveryNote;
      allocation.delivery_proof_url = proofUrl.trim();
      await allocation.save(session ? { session } : undefined);

      await ledger.appendAuditLog({
        eventType: 'WAGE_DISBURSED',
        payload: {
          contract_id: String(contract._id),
          allocation_id: String(allocation._id),
          petani_id: String(allocation.petani_id),
          jumlah_rp: allocation.jumlah_rp,
          delivery_note: allocation.delivery_note,
          delivery_proof_url: allocation.delivery_proof_url
        },
        actorId: req.user.id,
        workspaceId: contract.workspace_id,
        session
      });
      return { allocation };
    });

    if (result.status === 404) return res.status(404).json({ pesan: 'Kontrak atau alokasi tidak ditemukan.' });
    if (result.status === 400) return res.status(400).json({ pesan: 'Pencairan ini hanya berlaku untuk alokasi talangan_upah.' });
    if (result.status === 409) return res.status(409).json({ pesan: 'Alokasi upah tidak lagi berstatus allocated.' });
    res.json({ allocation: result.allocation, unchanged: Boolean(result.unchanged) });
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal mencatat pencairan kas kecil upah.', error: error.message });
  }
});

function settlementSnapshot(contract) {
  return {
    settlement_mode: contract.settlement_mode,
    tonase_aktual_kg: contract.tonase_aktual_kg,
    harga_spot_kg: contract.harga_spot_kg,
    harga_final_kg: contract.harga_final_kg,
    gross_revenue_rp: contract.gross_revenue_rp,
    total_input_rp: contract.total_input_rp,
    input_repaid_rp: contract.input_repaid_rp,
    rollover_pokok_input_rp: contract.rollover_pokok_input_rp,
    rollover_kuota_kg: contract.rollover_kuota_kg,
    rollover_interest_rp: contract.rollover_interest_rp,
    total_deduction_rp: contract.total_deduction_rp,
    platform_fee_rp: contract.platform_fee_rp,
    kopdes_fee_rp: contract.kopdes_fee_rp,
    net_income_petani_rp: contract.net_income_petani_rp,
    tonase_prediksi_lyri_kg: contract.tonase_prediksi_lyri_kg,
    mae_tonase: contract.mae_tonase
  };
}

function distributeHarvestTonnage(allocations, totalTonnage, suppliedDistribution) {
  const farmerIds = [...new Set(allocations.map(allocation => String(allocation.petani_id)))].sort();
  if (suppliedDistribution === undefined && farmerIds.length === 1) {
    return { valid: true, byFarmer: new Map([[farmerIds[0], totalTonnage]]) };
  }
  if (!Array.isArray(suppliedDistribution) || suppliedDistribution.length !== farmerIds.length) {
    return { valid: false };
  }

  const byFarmer = new Map();
  for (const entry of suppliedDistribution) {
    if (
      !entry ||
      !mongoose.isValidObjectId(entry.petani_id) ||
      !farmerIds.includes(String(entry.petani_id)) ||
      byFarmer.has(String(entry.petani_id)) ||
      (typeof entry.tonase_aktual_kg !== 'number' &&
        !(typeof entry.tonase_aktual_kg === 'string' && entry.tonase_aktual_kg.trim()))
    ) {
      return { valid: false };
    }
    const tonnage = Number(entry.tonase_aktual_kg);
    if (!Number.isFinite(tonnage) || tonnage < 0) return { valid: false };
    byFarmer.set(String(entry.petani_id), tonnage);
  }

  const distributedTotal = [...byFarmer.values()].reduce((sum, tonnage) => sum + tonnage, 0);
  if (Math.abs(distributedTotal - totalTonnage) > 0.01) return { valid: false };
  return { valid: true, byFarmer };
}

function allocatePrincipalRepayment(allocations, amountToRepay) {
  const principalByFarmer = new Map();
  for (const allocation of allocations) {
    const farmerId = String(allocation.petani_id);
    principalByFarmer.set(
      farmerId,
      (principalByFarmer.get(farmerId) || 0) + Number(allocation.jumlah_rp)
    );
  }
  const totalPrincipal = [...principalByFarmer.values()].reduce((sum, amount) => sum + amount, 0);
  const repaymentByFarmer = new Map();
  let assigned = 0;
  const farmerIds = [...principalByFarmer.keys()].sort();
  for (const farmerId of farmerIds) {
    const principal = principalByFarmer.get(farmerId);
    const share = totalPrincipal
      ? Math.min(principal, Math.floor(principal * amountToRepay / totalPrincipal))
      : 0;
    repaymentByFarmer.set(farmerId, share);
    assigned += share;
  }
  let remainder = Math.max(0, amountToRepay - assigned);
  for (const farmerId of farmerIds) {
    if (remainder <= 0) break;
    const principal = principalByFarmer.get(farmerId);
    const current = repaymentByFarmer.get(farmerId);
    const additional = Math.min(principal - current, remainder);
    repaymentByFarmer.set(farmerId, current + additional);
    remainder -= additional;
  }
  return { principalByFarmer, repaymentByFarmer };
}

async function updateFarmerPortfolios({
  contract,
  farmers,
  harvestByFarmer,
  repaymentByFarmer,
  principalByFarmer,
  session
}) {
  const contractId = String(contract._id);
  for (const farmer of farmers) {
    const farmerId = String(farmer._id);
    const tonnage = harvestByFarmer.get(farmerId);
    const principal = principalByFarmer.get(farmerId) || 0;
    const repaid = repaymentByFarmer.get(farmerId) || 0;
    const harvestedAt = contract.settled_at;

    const harvestExists = farmer.riwayat_panen.some(entry => entry.contract_id === contractId);
    if (!harvestExists) {
      farmer.riwayat_panen.push({
        contract_id: contractId,
        tanggal_panen: harvestedAt,
        musim: `${harvestedAt.getUTCFullYear()}-${String(harvestedAt.getUTCMonth() + 1).padStart(2, '0')}`,
        komoditas: contract.komoditas,
        tonase_aktual_kg: tonnage,
        volume_ton: tonnage / 1000,
        harga_final_kg: contract.harga_final_kg,
        kualitas: 'Tercatat melalui settlement',
        status_terpenuhi: tonnage > 0
      });
    }

    const financeExists = farmer.catatan_keuangan.some(entry => entry.contract_id === contractId);
    if (!financeExists) {
      farmer.catatan_keuangan.push({
        contract_id: contractId,
        tanggal: harvestedAt,
        jenis_transaksi: `Pelunasan pokok input kontrak ${contract.nomor_kontrak}`,
        nominal: repaid,
        pokok_input_rp: principal,
        status_lunas: repaid >= principal
      });
    }

    const portfolioScore = hitungSkorPortofolio(farmer);
    const previousBreakdown = farmer.lyri_terakhir?.breakdown || {};
    farmer.lyri_terakhir = hitungLYRI({
      ndviScore: previousBreakdown.vegetasi,
      bmkgScore: previousBreakdown.agroklimat,
      portofolioScore: portfolioScore
    });
    await farmer.save(session ? { session } : undefined);
  }
}

const settleContract = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ pesan: 'ID kontrak tidak valid.' });
  }

  const body = req.body || {};
  const tonaseAktual = Number(body.tonase_timbangan_aktual_kg ?? body.tonase_aktual_kg);
  const hargaSpot = Number(body.harga_spot_panen_kg ?? body.harga_spot_kg);
  const settlementMode = body.gagal_panen_parsial === true
    ? 'gagal_panen_parsial'
    : (body.mode || 'normal');
  const keyFromHeader = req.get('Idempotency-Key');
  const idempotencyKey = keyFromHeader || body.idempotency_key;
  if (
    !Number.isFinite(tonaseAktual) ||
    tonaseAktual <= 0 ||
    !Number.isFinite(hargaSpot) ||
    hargaSpot <= 0 ||
    !['normal', 'gagal_panen_parsial'].includes(settlementMode) ||
    typeof idempotencyKey !== 'string' ||
    !idempotencyKey.trim() ||
    idempotencyKey.length > 128 ||
    (keyFromHeader && body.idempotency_key && keyFromHeader !== body.idempotency_key)
  ) {
    return res.status(400).json({ pesan: 'Tonase, harga spot, mode, dan idempotency_key wajib valid.' });
  }

  const contractFilter = { _id: req.params.id };
  if (!req.isAdmin) contractFilter.pabrik_id = req.user.id;
  let claimed = false;
  try {
    const result = await withOptionalTransaction(async session => {
      let contract = await queryWithSession(
        ForwardContract.findOne(workspaceFilter(req, contractFilter)).select('+settlement_idempotency_key'),
        session
      );
      if (!contract) return { status: 404 };
      if (contract.status === 'settled') {
        if (contract.settlement_idempotency_key === idempotencyKey) {
          return {
            response: {
              contract_id: String(contract._id),
              status: contract.status,
              settled_at: contract.settled_at,
              settlement: settlementSnapshot(contract),
              idempotent: true
            }
          };
        }
        return { status: 409 };
      }
      if (!['input_allocated', 'in_progress'].includes(contract.status)) {
        return { status: 409 };
      }

      const allocations = await queryWithSession(InputAllocation.find(workspaceFilter(req, {
        contract_id: contract._id,
        status: { $ne: 'cancelled' }
      })), session);
      if (allocations.length === 0) return { status: 400 };
      const distribution = distributeHarvestTonnage(
        allocations,
        tonaseAktual,
        body.tonase_per_petani ?? body.hasil_panen_petani
      );
      if (!distribution.valid) return { status: 422 };

      const farmerIds = [...distribution.byFarmer.keys()];
      const farmers = await queryWithSession(User.find(workspaceFilter(req, {
        _id: { $in: farmerIds },
        role: 'petani'
      })), session);
      if (farmers.length !== farmerIds.length) return { status: 404 };
      const scores = farmers.map(farmer => {
        const score = farmer.lyri_terakhir?.skor_akhir;
        return Number.isFinite(Number(score)) && score !== null ? Number(score) : 50;
      });
      const averageLyri = scores.reduce((sum, score) => sum + score, 0) / scores.length;
      const predictedTonnage = Number(contract.kuota_ton || 0) * 1000 * averageLyri / 100;
      const settlement = calculateSettlement(
        contract,
        allocations,
        tonaseAktual,
        hargaSpot,
        settlementMode
      );

      contract = await queryWithSession(ForwardContract.findOneAndUpdate(
        workspaceFilter(req, {
          ...contractFilter,
          status: { $in: ['input_allocated', 'in_progress'] },
          settlement_idempotency_key: { $exists: false }
        }),
        { $set: { settlement_idempotency_key: idempotencyKey } },
        { new: true }
      ).select('+settlement_idempotency_key'), session);
      if (!contract) {
        const latestContract = await queryWithSession(
          ForwardContract.findOne(workspaceFilter(req, contractFilter)).select('+settlement_idempotency_key'),
          session
        );
        if (latestContract?.status === 'settled' &&
            latestContract.settlement_idempotency_key === idempotencyKey) {
          return {
            response: {
              contract_id: String(latestContract._id),
              status: latestContract.status,
              settled_at: latestContract.settled_at,
              settlement: settlementSnapshot(latestContract),
              idempotent: true
            }
          };
        }
        return { status: 409 };
      }
      claimed = true;

      const now = new Date();
      contract.tonase_aktual_kg = settlement.tonase_aktual_kg;
      contract.harga_spot_kg = settlement.harga_spot_kg;
      contract.harga_final_kg = settlement.harga_final_kg;
      contract.gross_revenue_rp = settlement.gross_revenue_rp;
      contract.total_deduction_rp = settlement.total_deduction_rp;
      contract.platform_fee_rp = settlement.platform_fee_rp;
      contract.kopdes_fee_rp = settlement.kopdes_fee_rp;
      contract.net_income_petani_rp = settlement.net_income_petani_rp;
      contract.total_input_rp = settlement.total_input_rp;
      contract.input_repaid_rp = settlement.input_repaid_rp;
      contract.settlement_mode = settlement.settlement_mode;
      contract.rollover_kuota_kg = settlement.rollover_kuota_kg;
      contract.rollover_pokok_input_rp = settlement.rollover_pokok_input_rp;
      contract.rollover_interest_rp = settlement.rollover_interest_rp;
      contract.tonase_prediksi_lyri_kg = Math.round(predictedTonnage);
      contract.mae_tonase = Math.abs(tonaseAktual - predictedTonnage);
      contract.status = 'settled';
      contract.settled_at = now;

      const { principalByFarmer, repaymentByFarmer } = allocatePrincipalRepayment(
        allocations,
        settlement.input_repaid_rp
      );
      await updateFarmerPortfolios({
        contract,
        farmers,
        harvestByFarmer: distribution.byFarmer,
        repaymentByFarmer,
        principalByFarmer,
        session
      });
      await contract.save(session ? { session } : undefined);

      await queryWithSession(InputAllocation.updateMany(
        workspaceFilter(req, {
          contract_id: contract._id,
          status: { $ne: 'cancelled' }
        }),
        { $set: { status: 'settled' } }
      ), session);

      await ledger.appendAuditLog({
        eventType: 'CONTRACT_SETTLED',
        payload: {
          contract_id: String(contract._id),
          nomor_kontrak: contract.nomor_kontrak,
          idempotency_key: idempotencyKey,
          tonase_aktual_kg: settlement.tonase_aktual_kg,
          harga_spot_kg: settlement.harga_spot_kg,
          harga_final_kg: settlement.harga_final_kg,
          gross_revenue_rp: settlement.gross_revenue_rp,
          total_input_rp: settlement.total_input_rp,
          total_deduction_rp: settlement.total_deduction_rp,
          platform_fee_rp: settlement.platform_fee_rp,
          kopdes_fee_rp: settlement.kopdes_fee_rp,
          net_income_petani_rp: settlement.net_income_petani_rp,
          settlement_mode: settlement.settlement_mode,
          input_repaid_rp: settlement.input_repaid_rp,
          rollover_pokok_input_rp: settlement.rollover_pokok_input_rp,
          rollover_kuota_kg: settlement.rollover_kuota_kg,
          rollover_interest_rp: settlement.rollover_interest_rp,
          tonase_prediksi_lyri_kg: contract.tonase_prediksi_lyri_kg,
          mae_tonase: contract.mae_tonase
        },
        actorId: req.user.id,
        workspaceId: contract.workspace_id,
        session
      });

      return {
        response: {
          contract_id: String(contract._id),
          status: contract.status,
          settled_at: contract.settled_at,
          settlement: { ...settlement, tonase_prediksi_lyri_kg: contract.tonase_prediksi_lyri_kg, mae_tonase: contract.mae_tonase }
        }
      };
    });

    if (result.status === 404) return res.status(404).json({ pesan: 'Kontrak atau petani tidak ditemukan.' });
    if (result.status === 409) return res.status(409).json({ pesan: 'Kontrak sudah diselesaikan atau tidak berada pada status yang dapat diselesaikan.' });
    if (result.status === 400) return res.status(400).json({ pesan: 'Tidak ada alokasi input aktif untuk diselesaikan.' });
    if (result.status === 422) {
      return res.status(422).json({ pesan: 'Untuk kontrak multi-petani, tonase tiap petani wajib diisi dan jumlahnya harus sama dengan tonase total.' });
    }
    res.json(result.response);
  } catch (error) {
    if (claimed) {
      try {
        await ForwardContract.updateOne(
          workspaceFilter(req, {
            ...contractFilter,
            settlement_idempotency_key: idempotencyKey,
            status: { $ne: 'settled' }
          }),
          { $unset: { settlement_idempotency_key: 1 } }
        );
      } catch (cleanupError) {
        console.error('Gagal melepas klaim idempotensi settlement:', cleanupError);
      }
    }
    res.status(500).json({ pesan: 'Gagal menyelesaikan settlement kontrak.', error: error.message });
  }
};

router.post('/:id/settle', verifikasiToken, tenantContext, authorizeRoles('pabrik', 'admin'), settleContract);
router.post('/:id/settlement', verifikasiToken, tenantContext, authorizeRoles('pabrik', 'admin'), settleContract);

router.get('/:id/allocations', verifikasiToken, tenantContext, authorizeRoles('kud', 'pabrik', 'petani', 'admin'), async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ pesan: 'ID kontrak tidak valid.' });
    }

    if (req.user.role === 'petani') {
      const allocations = await InputAllocation.find(workspaceFilter(req, {
        contract_id: req.params.id,
        petani_id: req.user.id
      })).populate({
        path: 'petani_id',
        select: 'nama role',
        match: { workspace_id: req.workspaceId }
      }).sort({ createdAt: 1 }).lean();
      return res.json(allocations);
    }

    const contractFilter = { _id: req.params.id };
    if (!req.isAdmin && req.user.role === 'kud') contractFilter.kopdes_id = req.user.id;
    if (!req.isAdmin && req.user.role === 'pabrik') contractFilter.pabrik_id = req.user.id;
    const contract = await ForwardContract.findOne(workspaceFilter(req, contractFilter));
    if (!contract) return res.status(404).json({ pesan: 'Kontrak tidak ditemukan.' });

    const match = req.isAdmin ? {} : { workspace_id: req.workspaceId };
    const allocations = await InputAllocation.find(workspaceFilter(req, {
      contract_id: contract._id
    })).populate({ path: 'petani_id', select: 'nama role', match })
      .sort({ createdAt: 1 })
      .lean();
    res.json(allocations);
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal mengambil alokasi kontrak.', error: error.message });
  }
});

module.exports = router;
