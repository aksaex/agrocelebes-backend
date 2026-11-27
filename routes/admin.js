const express = require('express');
const User = require('../models/User');
const ForwardContract = require('../models/ForwardContract');
// const Product = require('../models/Product'); // Dimatikan sementara
const { verifikasiToken } = require('../middleware/authMiddleware');
const { KUD_ROLE_VALUES, normalizeRole } = require('../utils/roles');

// IMPORT Cloudinary
const { cloudinary } = require('../config/cloudinary');

const router = express.Router();

// Satpam Khusus Super Admin
const khususAdmin = (req, res, next) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ pesan: 'Akses Ditolak! Anda bukan Super Admin.' });
  }
  next();
};

// =========================================================
// 1. ENDPOINT GET STATISTIK (Untuk 4 Kotak di Dashboard)
// =========================================================
router.get('/stats', verifikasiToken, khususAdmin, async (req, res) => {
  try {
    const [totalUsers, totalPetani, totalKud, totalPabrik, activeWorkspaces, lyriTotals, contractTotals] = await Promise.all([
      User.countDocuments({}),
      User.countDocuments({ role: 'petani' }),
      User.countDocuments({ role: { $in: KUD_ROLE_VALUES } }),
      User.countDocuments({ role: 'pabrik' }),
      User.distinct('workspace_id', {
        role: 'petani',
        workspace_id: { $exists: true, $ne: null }
      }),
      User.aggregate([
        { $match: { role: 'petani', 'lyri_terakhir.skor_akhir': { $type: 'number' } } },
        { $group: { _id: null, rataRataLyri: { $avg: '$lyri_terakhir.skor_akhir' } } }
      ]),
      ForwardContract.aggregate([
        {
          $group: {
            _id: null,
            totalKontrak: { $sum: 1 },
            totalTonase: { $sum: '$kuota_ton' },
            rataRataMaeTimbangan: {
              $avg: {
                $cond: [
                  { $and: [{ $eq: ['$status', 'settled'] }, { $gt: ['$tonase_prediksi_lyri_kg', 0] }] },
                  '$mae_tonase',
                  null
                ]
              }
            }
          }
        }
      ])
    ]);

    res.json({
      totalUsers,
      totalPetani,
      totalKud,
      totalPabrik,
      totalKontrak: contractTotals[0]?.totalKontrak || 0,
      totalTonase: contractTotals[0]?.totalTonase || 0,
      totalKlasterAktif: activeWorkspaces.length,
      rataRataLyri: lyriTotals[0]?.rataRataLyri ?? null,
      rataRataMaeTimbangan: contractTotals[0]?.rataRataMaeTimbangan ?? null
    });
  } catch (error) {
    console.error("Error Fetch Stats:", error);
    res.status(500).json({ pesan: 'Gagal mengambil statistik server.' });
  }
});

// =========================================================
// 2. ENDPOINT GET USERS 
// =========================================================
router.get('/users', verifikasiToken, khususAdmin, async (req, res) => {
  try {
    const users = await User.find().select('-password -geotag_idempotency_keys').sort({ createdAt: -1 }).lean();
    res.json(users.map(user => ({ ...user, role: normalizeRole(user.role) })));
  } catch (error) {
    res.status(500).json({ pesan: error.message });
  }
});

// =========================================================
// 3. ENDPOINT DELETE USER
// =========================================================
router.delete('/users/:id', verifikasiToken, khususAdmin, async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ pesan: 'Pengguna tidak ditemukan' });
    if (user.role === 'admin') return res.status(400).json({ pesan: 'Tidak bisa menghapus sesama Admin!' });

    // Hapus di MongoDB (HANYA USER SAJA, PRODUK DIMATIKAN)
    await User.findByIdAndDelete(req.params.id);

    // Beri respon sukses instan ke Frontend
    res.json({ pesan: 'Pengguna berhasil dilenyapkan dari database!' });

  } catch (error) {
    console.error("Error Delete User:", error);
    res.status(500).json({ pesan: 'Gagal menghapus pengguna.', error: error.message });
  }
});

module.exports = router;