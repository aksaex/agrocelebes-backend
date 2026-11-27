const express = require('express');
const mongoose = require('mongoose');
const LogisticsTrip = require('../models/LogisticsTrip');
const ForwardContract = require('../models/ForwardContract');
const ledger = require('../services/ledger.service');
const { verifikasiToken, authorizeRoles } = require('../middleware/authMiddleware');
const tenantContext = require('../middleware/tenantContext');
const { workspaceFilter } = require('../utils/workspace');

const router = express.Router();

function topologySupportsTransactions() {
  if (mongoose.connection.readyState !== 1) return false;
  const topology = mongoose.connection.getClient().topology;
  const type = topology && topology.description && topology.description.type;
  return type === 'ReplicaSetWithPrimary' || type === 'Sharded';
}

async function withOptionalTransaction(operation) {
  if (!topologySupportsTransactions()) return operation(null);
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

function validDate(value) {
  if (value === undefined || value === null || value === '') return { valid: true, date: undefined };
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? { valid: false, date: undefined }
    : { valid: true, date };
}

router.get('/', verifikasiToken, tenantContext, authorizeRoles('kud', 'pabrik', 'admin'), async (req, res) => {
  try {
    const filter = {};
    if (req.isAdmin) {
      if (req.query.workspace_id) filter.workspace_id = String(req.query.workspace_id);
    } else if (req.user.role === 'kud') {
      filter.kopdes_id = req.user.id;
    } else {
      const contracts = await ForwardContract.find(workspaceFilter(req, {
        pabrik_id: req.user.id
      })).select('_id').lean();
      filter.contract_id = { $in: contracts.map(contract => contract._id) };
    }

    const trips = await LogisticsTrip.find(workspaceFilter(req, filter))
      .populate({ path: 'contract_id', select: 'nomor_kontrak komoditas status' })
      .populate({ path: 'kopdes_id', select: 'nama nama_perusahaan' })
      .sort({ createdAt: -1 })
      .lean();
    res.json(trips);
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal mengambil daftar perjalanan logistik.', error: error.message });
  }
});

router.post('/', verifikasiToken, tenantContext, authorizeRoles('kud', 'admin'), async (req, res) => {
  const {
    contract_id: contractId,
    nomor_surat_jalan: nomorSuratJalan,
    nama_supir: namaSupir,
    plat_kendaraan: platKendaraan,
    koridor_rute: koridorRute,
    tarif_flat_per_ton: tarifPerTon,
    estimasi_tonase: estimasiTonase
  } = req.body || {};
  const waktuBerangkat = validDate(req.body?.waktu_berangkat);

  if (
    !mongoose.isValidObjectId(contractId) ||
    typeof nomorSuratJalan !== 'string' || !nomorSuratJalan.trim() ||
    typeof namaSupir !== 'string' || !namaSupir.trim() ||
    typeof platKendaraan !== 'string' || !platKendaraan.trim() ||
    typeof koridorRute !== 'string' || !koridorRute.trim() ||
    !Number.isFinite(Number(tarifPerTon)) || Number(tarifPerTon) < 0 ||
    !Number.isFinite(Number(estimasiTonase)) || Number(estimasiTonase) <= 0 ||
    !waktuBerangkat.valid
  ) {
    return res.status(400).json({ pesan: 'Data surat jalan atau estimasi muatan tidak valid.' });
  }

  try {
    const result = await withOptionalTransaction(async session => {
      const contract = await queryWithSession(ForwardContract.findOne(
        workspaceFilter(req, { _id: contractId })
      ), session);
      if (!contract) return { status: 404 };
      if (!req.isAdmin && String(contract.kopdes_id) !== String(req.user.id)) {
        return { status: 404 };
      }

      const [trip] = await LogisticsTrip.create([{
        workspace_id: contract.workspace_id,
        contract_id: contract._id,
        kopdes_id: contract.kopdes_id,
        nomor_surat_jalan: nomorSuratJalan.trim(),
        nama_supir: namaSupir.trim(),
        plat_kendaraan: platKendaraan.trim().toUpperCase(),
        koridor_rute: koridorRute.trim(),
        tarif_flat_per_ton: Number(tarifPerTon),
        estimasi_tonase: Number(estimasiTonase),
        status: 'scheduled',
        ...(waktuBerangkat.date ? { waktu_berangkat: waktuBerangkat.date } : {})
      }], session ? { session } : undefined);

      await ledger.appendAuditLog({
        eventType: 'LOGISTICS_DISPATCHED',
        payload: {
          trip_id: String(trip._id),
          contract_id: String(contract._id),
          nomor_surat_jalan: trip.nomor_surat_jalan,
          estimasi_tonase: trip.estimasi_tonase,
          status: trip.status
        },
        actorId: req.user.id,
        workspaceId: trip.workspace_id,
        session
      });
      return { trip };
    });

    if (result.status === 404) return res.status(404).json({ pesan: 'Kontrak tidak ditemukan di workspace atau Kopdes ini.' });
    res.status(201).json({ trip: result.trip });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ pesan: 'Nomor surat jalan sudah digunakan di workspace ini.' });
    }
    res.status(500).json({ pesan: 'Gagal membuat surat jalan digital.', error: error.message });
  }
});

router.put('/:id/status', verifikasiToken, tenantContext, authorizeRoles('kud', 'pabrik', 'admin'), async (req, res) => {
  const nextStatus = req.body?.status;
  if (!mongoose.isValidObjectId(req.params.id) || !['in_transit', 'delivered'].includes(nextStatus)) {
    return res.status(400).json({ pesan: 'ID perjalanan atau status tidak valid.' });
  }

  try {
    const result = await withOptionalTransaction(async session => {
      const trip = await queryWithSession(LogisticsTrip.findOne(
        workspaceFilter(req, { _id: req.params.id })
      ), session);
      if (!trip) return { status: 404 };

      const contract = await queryWithSession(ForwardContract.findOne(
        workspaceFilter(req, { _id: trip.contract_id })
      ), session);
      if (!contract) return { status: 404 };
      if (!req.isAdmin && (
        (req.user.role === 'kud' && String(trip.kopdes_id) !== String(req.user.id)) ||
        (req.user.role === 'pabrik' && String(contract.pabrik_id) !== String(req.user.id))
      )) {
        return { status: 404 };
      }
      if (trip.status === nextStatus) return { trip, unchanged: true };

      const validTransition =
        (trip.status === 'scheduled' && nextStatus === 'in_transit') ||
        (trip.status === 'in_transit' && nextStatus === 'delivered');
      if (!validTransition) return { status: 409 };

      trip.status = nextStatus;
      if (nextStatus === 'in_transit' && !trip.waktu_berangkat) {
        trip.waktu_berangkat = new Date();
      }
      if (nextStatus === 'delivered') trip.waktu_tiba = new Date();
      await trip.save(session ? { session } : undefined);

      await ledger.appendAuditLog({
        eventType: nextStatus === 'delivered' ? 'LOGISTICS_DELIVERED' : 'LOGISTICS_IN_TRANSIT',
        payload: {
          trip_id: String(trip._id),
          contract_id: String(contract._id),
          nomor_surat_jalan: trip.nomor_surat_jalan,
          status: trip.status,
          waktu_berangkat: trip.waktu_berangkat,
          waktu_tiba: trip.waktu_tiba
        },
        actorId: req.user.id,
        workspaceId: trip.workspace_id,
        session
      });
      return { trip };
    });

    if (result.status === 404) return res.status(404).json({ pesan: 'Perjalanan logistik tidak ditemukan.' });
    if (result.status === 409) return res.status(409).json({ pesan: 'Transisi status perjalanan tidak diizinkan.' });
    res.json({ trip: result.trip });
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal memperbarui status perjalanan.', error: error.message });
  }
});

module.exports = router;
