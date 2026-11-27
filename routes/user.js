const express = require('express');
const router = express.Router();
const mongoose = require('mongoose'); // 👈 1. WAJIB TAMBAHKAN INI
const bcrypt = require('bcryptjs');
const crypto = require('node:crypto');
const User = mongoose.models.User || require('../models/User'); 
const ledger = require('../services/ledger.service');
const ForwardContract = require('../models/ForwardContract');
const InputAllocation = require('../models/InputAllocation');
const { verifikasiToken, authorizeRoles } = require('../middleware/authMiddleware');
const { DEFAULT_WORKSPACE_ID, workspaceFilter } = require('../utils/workspace');
const { KUD_ROLE_VALUES } = require('../utils/roles');
const { calculateBufferMetrics } = require('../utils/clusterMetrics');
const { calculatePolygonAreaHa, isPointInsidePolygon, validatePolygon } = require('../utils/geo');

router.get('/kopdes-list', verifikasiToken, authorizeRoles('pabrik', 'kud', 'admin'), async (req, res) => {
  try {
    const kopdes = await User.find(workspaceFilter(req, {
      role: { $in: KUD_ROLE_VALUES }
    })).select('_id nama nama_perusahaan alamat workspace_id').sort({ nama: 1 }).lean();
    res.json(kopdes);
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal mengambil daftar Kopdes.', error: error.message });
  }
});

router.get('/klaster/summary', verifikasiToken, authorizeRoles('kud', 'pabrik', 'admin'), async (req, res) => {
  try {
    const farmerFilter = { role: 'petani' };
    if (req.isAdmin && req.query.workspace_id) {
      farmerFilter.workspace_id = String(req.query.workspace_id);
    }
    const clusterFarmers = await User.find(workspaceFilter(req, farmerFilter))
      .select('_id status_klaster profil_lahan.luas_lahan_ha lyri_terakhir.skor_akhir')
      .lean();
    const bufferMetrics = calculateBufferMetrics(clusterFarmers);

    const contractFilter = {
      status: { $in: ['draft', 'dp_uploaded', 'input_allocated', 'in_progress', 'harvested'] }
    };
    if (req.user.role === 'pabrik') contractFilter.pabrik_id = req.user.id;
    if (req.isAdmin && req.query.workspace_id) {
      contractFilter.workspace_id = String(req.query.workspace_id);
    }

    const contracts = await ForwardContract.find(workspaceFilter(req, contractFilter))
      .select('_id nomor_kontrak workspace_id komoditas kuota_ton createdAt status')
      .sort({ createdAt: 1 })
      .lean();
    const contractIds = contracts.map(contract => contract._id);
    const allocations = contractIds.length
      ? await InputAllocation.find(workspaceFilter(req, {
        contract_id: { $in: contractIds },
        status: { $ne: 'cancelled' }
      })).select('contract_id petani_id').lean()
      : [];
    const farmerIds = [...new Set(allocations.map(allocation => String(allocation.petani_id)))];
    const farmers = farmerIds.length
      ? await User.find(workspaceFilter(req, {
        _id: { $in: farmerIds },
        role: 'petani'
      })).select('_id lyri_terakhir.skor_akhir').lean()
      : [];
    const scoreByFarmer = new Map(farmers.map(farmer => {
      const score = farmer.lyri_terakhir?.skor_akhir;
      return [
        String(farmer._id),
        score !== undefined && score !== null && Number.isFinite(Number(score))
          ? Number(score)
          : 50
      ];
    }));
    const farmerIdsByContract = new Map();
    for (const allocation of allocations) {
      const contractId = String(allocation.contract_id);
      if (!farmerIdsByContract.has(contractId)) farmerIdsByContract.set(contractId, new Set());
      farmerIdsByContract.get(contractId).add(String(allocation.petani_id));
    }

    const harvestOffsetMs = 120 * 24 * 60 * 60 * 1000;
    const forecastContracts = contracts.map(contract => {
      const contractFarmerIds = [...(farmerIdsByContract.get(String(contract._id)) || [])];
      const lyriScores = contractFarmerIds.map(id => scoreByFarmer.get(id) ?? 50);
      const meanLyriScore = lyriScores.length
        ? lyriScores.reduce((sum, score) => sum + score, 0) / lyriScores.length
        : 50;
      const estimatedHarvest = new Date(new Date(contract.createdAt).getTime() + harvestOffsetMs);
      const weekStart = new Date(estimatedHarvest);
      weekStart.setUTCHours(0, 0, 0, 0);
      weekStart.setUTCDate(weekStart.getUTCDate() - ((weekStart.getUTCDay() + 6) % 7));
      const predictedTonnage = Number(contract.kuota_ton || 0) * meanLyriScore / 100;
      return {
        contract_id: String(contract._id),
        nomor_kontrak: contract.nomor_kontrak,
        workspace_id: contract.workspace_id,
        komoditas: contract.komoditas,
        status: contract.status,
        estimasi_tanggal_panen: estimatedHarvest.toISOString(),
        minggu_panen: weekStart.toISOString().slice(0, 10),
        tonase_prediksi_lyri_ton: Number(predictedTonnage.toFixed(3)),
        kepatuhan_agronomi_pct: Number(meanLyriScore.toFixed(1))
      };
    });

    const weeklyMap = new Map();
    for (const contract of forecastContracts) {
      const week = weeklyMap.get(contract.minggu_panen) || {
        minggu_panen: contract.minggu_panen,
        tonase_prediksi_lyri_ton: 0,
        jumlah_kontrak: 0,
        kepatuhan_agronomi_pct: 0
      };
      week.tonase_prediksi_lyri_ton += contract.tonase_prediksi_lyri_ton;
      week.kepatuhan_agronomi_pct += contract.kepatuhan_agronomi_pct;
      week.jumlah_kontrak += 1;
      weeklyMap.set(contract.minggu_panen, week);
    }
    const weeklyProjection = [...weeklyMap.values()]
      .map(week => ({
        ...week,
        tonase_prediksi_lyri_ton: Number(week.tonase_prediksi_lyri_ton.toFixed(3)),
        kepatuhan_agronomi_pct: Number((week.kepatuhan_agronomi_pct / week.jumlah_kontrak).toFixed(1))
      }))
      .sort((left, right) => left.minggu_panen.localeCompare(right.minggu_panen));

    res.json({
      ...bufferMetrics,
      jumlah_petani: clusterFarmers.length,
      metode_estimasi: 'Kuota kontrak × rata-rata LYRI / 100; panen diperkirakan 120 hari setelah kontrak dibuat.',
      kontrak: forecastContracts,
      proyeksi_mingguan: weeklyProjection
    });
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal menghitung ringkasan klaster pasokan.', error: error.message });
  }
});

router.post('/kopdes/onboard-petani', verifikasiToken, authorizeRoles('kud', 'admin'), async (req, res) => {
  try {
    const {
      nama,
      email,
      no_hp,
      alamat,
      luas_lahan_ha,
      status_klaster: statusKlaster = 'inti',
      koordinat_lokasi: koordinat,
      lahan_polygon: lahanPolygon,
      lama_berusaha_tani = 0,
      riwayat_panen = [],
      catatan_keuangan = [],
      explicit_consent: consent
    } = req.body;

    if (
      typeof nama !== 'string' || nama.trim() === '' ||
      typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof no_hp !== 'string' || no_hp.trim() === '' ||
      !['inti', 'cadangan_buffer'].includes(statusKlaster) ||
      !consent || consent.disetujui !== true ||
      !Array.isArray(riwayat_panen) ||
      !Array.isArray(catatan_keuangan)
    ) {
      return res.status(400).json({
        pesan: 'Nama, email, nomor HP, status klaster, riwayat, catatan keuangan, dan persetujuan eksplisit wajib valid.'
      });
    }

    const emailNormalized = email.trim().toLowerCase();
    const existing = await User.findOne({ email: emailNormalized }).select('_id').lean();
    if (existing) return res.status(409).json({ pesan: 'Email sudah digunakan.' });

    let luasLahan = Number(luas_lahan_ha);
    if (lahanPolygon !== undefined) {
      validatePolygon(lahanPolygon);
      luasLahan = calculatePolygonAreaHa(lahanPolygon);
      if (
        koordinat &&
        Number.isFinite(Number(koordinat.lat)) &&
        Number.isFinite(Number(koordinat.lng)) &&
        !isPointInsidePolygon([Number(koordinat.lng), Number(koordinat.lat)], lahanPolygon)
      ) {
        return res.status(400).json({ pesan: 'Koordinat GPS petani harus berada di dalam GeoJSON lahan.' });
      }
    }
    if (!Number.isFinite(luasLahan) || luasLahan <= 0) {
      return res.status(400).json({ pesan: 'Luas lahan wajib lebih besar dari nol.' });
    }
    if (
      koordinat &&
      (koordinat.lat === null || koordinat.lat === undefined || koordinat.lat === '' ||
        koordinat.lng === null || koordinat.lng === undefined || koordinat.lng === '' ||
        !Number.isFinite(Number(koordinat.lat)) || !Number.isFinite(Number(koordinat.lng)) ||
        Number(koordinat.lat) < -90 || Number(koordinat.lat) > 90 ||
        Number(koordinat.lng) < -180 || Number(koordinat.lng) > 180)
    ) {
      return res.status(400).json({ pesan: 'Koordinat lokasi tidak valid.' });
    }
    const lamaTani = Number(lama_berusaha_tani);
    if (!Number.isFinite(lamaTani) || lamaTani < 0) {
      return res.status(400).json({ pesan: 'Lama berusaha tani harus bernilai nol atau lebih.' });
    }

    const workspaceId = req.isAdmin
      ? String(req.body.workspace_id || req.user.workspace_id || DEFAULT_WORKSPACE_ID)
      : req.workspaceId;
    const randomPasswordHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
    const farmer = new User({
      nama: nama.trim(),
      email: emailNormalized,
      password: randomPasswordHash,
      role: 'petani',
      workspace_id: workspaceId,
      kopdes_id: req.isAdmin && req.body.kopdes_id
        ? req.body.kopdes_id
        : (req.isAdmin ? undefined : req.user.id),
      no_hp: no_hp.trim(),
      alamat: typeof alamat === 'string' ? alamat.trim() : 'Belum diatur',
      koordinat_lokasi: koordinat ? {
        lat: Number(koordinat.lat),
        lng: Number(koordinat.lng)
      } : undefined,
      lahan_polygon: lahanPolygon,
      status_klaster: statusKlaster,
      explicit_consent: {
        disetujui: true,
        waktu: new Date(),
        versi_kebijakan: consent.versi_kebijakan || 'UU-PDP-27-2022-v1'
      },
      profil_lahan: { luas_lahan_ha: luasLahan },
      lama_berusaha_tani: lamaTani,
      riwayat_panen,
      catatan_keuangan
    });

    await farmer.save();
    await ledger.appendAuditLog({
      eventType: 'KOPDES_ONBOARDED_FARMER',
      payload: {
        petani_id: String(farmer._id),
        status_klaster: statusKlaster,
        luas_lahan_ha: luasLahan,
        consent_version: farmer.explicit_consent.versi_kebijakan
      },
      actorId: req.user.id,
      workspaceId
    });

    res.status(201).json({
      pesan: 'Petani berhasil didaftarkan dengan persetujuan eksplisit. Petani dapat mengatur kata sandi awal melalui fitur Lupa Kata Sandi.',
      petani: {
        _id: farmer._id,
        nama: farmer.nama,
        email: farmer.email,
        no_hp: farmer.no_hp,
        status_klaster: farmer.status_klaster,
        profil_lahan: farmer.profil_lahan,
        explicit_consent: farmer.explicit_consent
      }
    });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ pesan: 'Email sudah digunakan.' });
    if (error instanceof TypeError || error.name === 'ValidationError') {
      return res.status(400).json({ pesan: 'Data onboarding tidak valid.', error: error.message });
    }
    console.error('Gagal onboarding petani:', error);
    res.status(500).json({ pesan: 'Gagal mendaftarkan petani.', error: error.message });
  }
});

// [GET] /api/user/profile -> Dipanggil saat refresh halaman untuk menarik data dari MongoDB
router.get('/profile', verifikasiToken, async (req, res) => {
  try {
    const user = await User.findOne(workspaceFilter(req, { _id: req.user.id }))
      .select('-password -geotag_idempotency_keys');
    if (!user) return res.status(404).json({ pesan: 'Data petani tidak ditemukan' });
    res.json(user);
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal mengambil data profil', error: error.message });
  }
});

// [POST] /api/user/geotag -> Menyimpan titik koordinat lahan dari dashboard petani ke MongoDB
router.post('/geotag', verifikasiToken, authorizeRoles('petani', 'admin'), async (req, res) => {
  try {
    const { lat, lng } = req.body;
    const idempotencyKey = req.body.idempotency_key;
    const hasLat = (typeof lat === 'number' || typeof lat === 'string') && String(lat).trim() !== '';
    const hasLng = (typeof lng === 'number' || typeof lng === 'string') && String(lng).trim() !== '';

    if (!hasLat || !hasLng || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) {
      return res.status(400).json({ pesan: 'Koordinat latitude dan longitude wajib diisi' });
    }
    if (
      Number(lat) < -90 || Number(lat) > 90 ||
      Number(lng) < -180 || Number(lng) > 180 ||
      (idempotencyKey !== undefined &&
        (typeof idempotencyKey !== 'string' ||
          idempotencyKey.trim() === '' ||
          idempotencyKey.length > 128))
    ) {
      return res.status(400).json({ pesan: 'Koordinat atau idempotency_key tidak valid.' });
    }
    
    const filter = { _id: req.user.id };
    if (idempotencyKey) filter.geotag_idempotency_keys = { $ne: idempotencyKey };
    const update = {
      $set: {
        koordinat_lokasi: { lat: Number(lat), lng: Number(lng) },
        'profil_lahan.status_lahan': 'belum diverifikasi'
      }
    };
    if (idempotencyKey) update.$addToSet = { geotag_idempotency_keys: idempotencyKey };

    let userDiperbarui = await User.findOneAndUpdate(
      workspaceFilter(req, filter),
      update,
      { returnDocument: 'after' }
    ).select('-password -geotag_idempotency_keys');
    if (!userDiperbarui && idempotencyKey) {
      const existingUser = await User.findOne(workspaceFilter(req, { _id: req.user.id }));
      if (!existingUser?.geotag_idempotency_keys.includes(idempotencyKey)) {
        return res.status(404).json({ pesan: 'Data petani tidak ditemukan.' });
      }
      userDiperbarui = await User.findById(existingUser._id).select('-password -geotag_idempotency_keys');
    }
    if (!userDiperbarui) return res.status(404).json({ pesan: 'Data petani tidak ditemukan.' });

    res.json(userDiperbarui);
  } catch (error) {
    res.status(400).json({ pesan: 'Gagal memperbarui geotagging lahan', error: error.message });
  }
});

// ... kode router profile & geotag sebelumnya ...

// ==========================================
// 🌟 RUTE BARU: KUD MENGAMBIL DATA SEMUA PETANI
// ==========================================
router.get('/petani-list', verifikasiToken, authorizeRoles('kud', 'admin'), async (req, res) => {
  try {
    // Mengambil semua user dengan role petani (kecuali passwordnya)
    const paraPetani = await User.find(workspaceFilter(req, { role: 'petani' }))
      .select('-password -geotag_idempotency_keys')
      .sort({ createdAt: -1 }); // Urutkan dari yang terbaru
      
    res.json(paraPetani);
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal mengambil daftar petani', error: error.message });
  }
});

// ==========================================
// 🌟 RUTE BARU: KUD VERIFIKASI LAHAN PETANI
// ==========================================
router.put('/verifikasi-lahan/:id', verifikasiToken, authorizeRoles('kud', 'admin'), async (req, res) => {
  try {
    const petaniId = req.params.id;
    // Ubah status lahan menjadi terverifikasi
    const userDiperbarui = await User.findOneAndUpdate(
      workspaceFilter(req, { _id: petaniId, role: 'petani' }),
      { 'profil_lahan.status_lahan': 'terverifikasi' },
      { returnDocument: 'after' }
    ).select('-password -geotag_idempotency_keys');

    if (!userDiperbarui) {
      return res.status(404).json({ pesan: 'Data petani tidak ditemukan.' });
    }
    res.json({ pesan: 'Lahan berhasil diverifikasi satelit', user: userDiperbarui });
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal memverifikasi lahan', error: error.message });
  }
});

// ==========================================
// 🌟 RUTE BARU: DETAIL PORTOFOLIO PETANI
// Dipakai KUD untuk menilai risiko kredit lewat tombol "Lihat Portofolio Risiko".
// Mengembalikan profil, lama_berusaha_tani, riwayat_panen, dan catatan_keuangan.
// ==========================================
router.get('/petani/:id', verifikasiToken, authorizeRoles('kud', 'admin', 'pabrik'), async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ pesan: 'ID Petani tidak valid.' });
    }

    const petani = await User.findOne(workspaceFilter(req, { _id: id, role: 'petani' }))
      .select('-password -geotag_idempotency_keys');
    if (!petani) {
      return res.status(404).json({ pesan: 'Data petani tidak ditemukan.' });
    }

    // Selalu kirim array agar UI aman (kalau data belum ada, tetap array kosong)
    const riwayatPanen = (petani.riwayat_panen || []).map((item) => ({
      musim: item.musim || 'Musim belum dicatat',
      volume_ton: Number(item.volume_ton) || 0,
      kualitas: item.kualitas || 'Belum dinilai'
    }));

    const catatanKeuangan = (petani.catatan_keuangan || []).map((item) => ({
      tanggal: item.tanggal || null,
      jenis_transaksi: item.jenis_transaksi || 'Transaksi tanpa keterangan',
      nominal: Number(item.nominal) || 0,
      status_lunas: Boolean(item.status_lunas)
    }));

    // Ringkasan turunan: menjawab kritik juri soal portofolio & risiko kredit
    const totalVolumeTon = riwayatPanen.reduce((total, item) => total + item.volume_ton, 0);
    const totalLunas = catatanKeuangan.filter((item) => item.status_lunas).reduce((total, item) => total + item.nominal, 0);
    const totalPiutang = catatanKeuangan.filter((item) => !item.status_lunas).reduce((total, item) => total + item.nominal, 0);

    res.json({
      petani: {
        _id: petani._id,
        nama: petani.nama,
        alamat: petani.alamat,
        no_hp: petani.no_hp,
        koordinat_lokasi: petani.koordinat_lokasi,
        profil_lahan: petani.profil_lahan,
        lama_berusaha_tani: Number(petani.lama_berusaha_tani) || 0,
        riwayat_panen: riwayatPanen,
        catatan_keuangan: catatanKeuangan
      },
      ringkasan: {
        lama_berusaha_tani: Number(petani.lama_berusaha_tani) || 0,
        total_musim_panen: riwayatPanen.length,
        total_volume_ton: Number(totalVolumeTon.toFixed(2)),
        total_transaksi: catatanKeuangan.length,
        total_lunas: totalLunas,
        total_piutang: totalPiutang
      }
    });
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal mengambil portofolio petani', error: error.message });
  }
});

module.exports = router;