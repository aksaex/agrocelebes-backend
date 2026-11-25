const express = require('express');
const mongoose = require('mongoose');
const Escrow = require('../models/Escrow');
const User = require('../models/User');
const Lelang = require('../models/Lelang');
const ledger = require('../services/ledger.service');
const { verifikasiToken, authorizeRoles } = require('../middleware/authMiddleware');

const router = express.Router();

const MAX_TRANSACTION_ATTEMPTS = 3;

function getTopologyType() {
  if (mongoose.connection.readyState !== 1) return null;
  const client = mongoose.connection.getClient();
  return client.topology && client.topology.description
    ? client.topology.description.type
    : null;
}

function isChainIndexDuplicate(error) {
  if (error.code !== 11000) return false;
  if (error.keyPattern) {
    return Object.prototype.hasOwnProperty.call(error.keyPattern, 'chain_index');
  }
  if (error.keyValue) {
    return Object.prototype.hasOwnProperty.call(error.keyValue, 'chain_index');
  }
  return typeof error.message === 'string' && error.message.includes('chain_index');
}

async function withBusinessTransaction(operation) {
  const topologyType = getTopologyType();
  if (topologyType !== 'ReplicaSetWithPrimary' && topologyType !== 'Sharded') {
    return operation(null);
  }

  for (let attempt = 1; attempt <= MAX_TRANSACTION_ATTEMPTS; attempt += 1) {
    const session = await mongoose.connection.startSession();
    try {
      let result;
      await session.withTransaction(async () => {
        result = await operation(session);
      });
      return result;
    } catch (error) {
      if (!isChainIndexDuplicate(error) || attempt === MAX_TRANSACTION_ATTEMPTS) {
        throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    } finally {
      await session.endSession();
    }
  }

  throw new Error('Escrow transaction failed without a result.');
}

function findById(Model, id, session) {
  const query = Model.findById(id);
  return session ? query.session(session) : query;
}

async function createDocument(Model, data, session) {
  if (!session) {
    return Model.create(data);
  }
  const [document] = await Model.create([data], { session });
  return document;
}

function saveDocument(document, session) {
  return session ? document.save({ session }) : document.save();
}

const withUsers = (query) => query
  .populate('petani_id', 'nama role koordinat_lokasi profil_lahan')
  .populate('kud_id', 'nama role nama_perusahaan')
  .populate('pabrik_id', 'nama role nama_perusahaan')
  .populate('kios_id', 'nama role nama_perusahaan');

// ==========================================
// 🌟 RUTE: AMBIL KONTRAK AKTIF PETANI
// ==========================================
router.get('/petani-aktif', verifikasiToken, authorizeRoles('petani', 'admin'), async (req, res) => {
  try {
    const kontrak = await Escrow.findOne({ petani_id: req.user.id }).sort({ createdAt: -1 });
    res.json(kontrak);
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal mengambil kontrak', error: error.message });
  }
});

// ==========================================
// 🌟 RUTE: AJUKAN PINJAMAN & AUTO-AGREGASI LELANG
// ==========================================
router.post('/ajukan-pinjaman', verifikasiToken, authorizeRoles('petani', 'admin'), async (req, res) => {
  try {
    let kontrakBaru;
    let lelangAktif;
    await withBusinessTransaction(async session => {
      const petaniQuery = User.findById(req.user.id);
      const petani = session ? await petaniQuery.session(session) : await petaniQuery;
      const luas = petani.profil_lahan?.luas_lahan_ha || 1;
      const targetTonase = luas * 5;
      const hargaPerTon = 7200000;
      const totalNilaiKontrak = targetTonase * hargaPerTon;

      kontrakBaru = await createDocument(Escrow, {
        petani_id: req.user.id,
        komoditas: 'Gabah Premium Demo',
        tonase: targetTonase,
        nilai_kontrak: totalNilaiKontrak,
        status: 'pending',
        catatan: `Kontrak diajukan untuk lahan ${luas} Ha.`
      }, session);

      const defaultKudQuery = User.findOne({ role: 'kud' });
      const defaultKud = session
        ? await defaultKudQuery.session(session)
        : await defaultKudQuery;

      const lelangQuery = Lelang.findOne({ status: 'open', komoditas: 'Gabah Premium Demo' });
      lelangAktif = session ? await lelangQuery.session(session) : await lelangQuery;

      if (!lelangAktif && defaultKud) {
        lelangAktif = await createDocument(Lelang, {
          kud_id: defaultKud._id,
          komoditas: 'Gabah Premium Demo',
          tonase_target: 30,
          tonase_terkumpul: targetTonase,
          petani_tergabung: [req.user.id]
        }, session);
      } else if (lelangAktif) {
        lelangAktif.tonase_terkumpul += targetTonase;
        if (!lelangAktif.petani_tergabung.includes(req.user.id)) {
          lelangAktif.petani_tergabung.push(req.user.id);
        }
        if (lelangAktif.tonase_terkumpul >= lelangAktif.tonase_target) {
          lelangAktif.status = 'closed';
        }
        await saveDocument(lelangAktif, session);
      }

      await ledger.appendAuditLog({
        eventType: 'ESCROW_APPLICATION_SUBMITTED',
        payload: {
          escrow_id: String(kontrakBaru._id),
          komoditas: kontrakBaru.komoditas,
          tonase: kontrakBaru.tonase,
          nilai_kontrak: kontrakBaru.nilai_kontrak
        },
        actorId: req.user.id,
        session
      });
    });

    res.status(201).json({ 
      kontrak: kontrakBaru, 
      lelang_info: lelangAktif ? `Tergabung dalam lelang. Terkumpul: ${lelangAktif.tonase_terkumpul}/${lelangAktif.tonase_target} Ton` : '' 
    });
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal memproses pengajuan', error: error.message });
  }
});

// ==========================================
// 🌟 RUTE: AMBIL DAFTAR ESCROW
// ==========================================
router.get('/', verifikasiToken, authorizeRoles('petani', 'kud', 'pabrik', 'kios', 'admin'), async (req, res) => {
  try {
    let query = {};
    if (req.user.role === 'petani') query = { petani_id: req.user.id };
    else if (req.user.role === 'kud') query = { $or: [{ status: 'pending' }, { kud_id: req.user.id }] };
    else if (req.user.role === 'pabrik') query = { $or: [{ status: 'verifikasi_lahan' }, { pabrik_id: req.user.id }] };
    else if (req.user.role === 'kios') query = { $or: [{ status: 'dp_locked' }, { kios_id: req.user.id }] };

    const data = await withUsers(Escrow.find(query).sort({ createdAt: -1 }));
    res.json(data);
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal mengambil data', error: error.message });
  }
});

router.get('/agregasi/tonase', verifikasiToken, authorizeRoles('kud', 'pabrik', 'admin'), async (req, res) => {
  try {
    const contracts = await Escrow.find();
    const totalPerKomoditas = contracts.reduce((acc, item) => {
      const key = item.komoditas || 'Tanpa Kategori';
      acc[key] = (acc[key] || 0) + item.tonase;
      return acc;
    }, {});
    res.json(totalPerKomoditas);
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal menghitung agregasi', error: error.message });
  }
});

// ==========================================
// 🌟 RUTE ESTAFET: KUD VERIFIKASI + BPD SIMULASI
// ==========================================
router.put('/:id/verify-land', verifikasiToken, authorizeRoles('kud', 'admin'), async (req, res) => {
  try {
    const result = await withBusinessTransaction(async session => {
      const doc = await findById(Escrow, req.params.id, session);
      if (!doc) return { status: 404 };

      const previousStatus = doc.status;
      if (req.user.role === 'kud') doc.kud_id = req.user.id;
      doc.status = 'verifikasi_lahan';
      doc.virtual_account = `8888${Math.floor(10000000 + Math.random() * 90000000)}`;
      doc.catatan = `Lahan diverifikasi. Menunggu DP Pabrik via VA BPD: ${doc.virtual_account}`;
      await saveDocument(doc, session);

      await ledger.appendAuditLog({
        eventType: 'ESCROW_LAND_VERIFIED',
        payload: {
          escrow_id: String(doc._id),
          previous_status: previousStatus,
          status: doc.status,
          virtual_account: doc.virtual_account
        },
        actorId: req.user.id,
        session
      });
      return { doc };
    });

    if (result.status === 404) {
      return res.status(404).json({ pesan: 'Data tidak ditemukan' });
    }
    res.json(result.doc);
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal verifikasi lahan', error: error.message });
  }
});

// ==========================================
// 🌟 RUTE BARU: PABRIK KUNCI DP (AMBIL KONTRAK)
// ==========================================
router.put('/:id/lock-dp', verifikasiToken, authorizeRoles('pabrik', 'admin'), async (req, res) => {
  try {
    const result = await withBusinessTransaction(async session => {
      const escrow = await findById(Escrow, req.params.id, session);
      if (!escrow) return { status: 404 };
      if (escrow.status !== 'verifikasi_lahan') return { status: 400 };

      const previousStatus = escrow.status;
      if (req.user.role === 'pabrik') {
        escrow.pabrik_id = req.user.id;
      }
      escrow.status = 'dp_locked';
      escrow.catatan = 'Kontrak diambil offtaker. DP sedang diproses atau telah dibayarkan.';
      await saveDocument(escrow, session);

      await ledger.appendAuditLog({
        eventType: 'ESCROW_DP_LOCKED',
        payload: {
          escrow_id: String(escrow._id),
          previous_status: previousStatus,
          status: escrow.status
        },
        actorId: req.user.id,
        session
      });
      return { escrow };
    });

    if (result.status === 404) {
      return res.status(404).json({ pesan: 'Kontrak tidak ditemukan.' });
    }
    if (result.status === 400) {
      return res.status(400).json({ pesan: 'Kontrak belum divalidasi satelit atau sudah diproses.' });
    }
    res.json({ pesan: 'Kontrak berhasil diambil dan DP dikunci.', escrow: result.escrow });
  } catch (error) {
    console.error("Error saat lock-dp:", error);
    res.status(500).json({ pesan: 'Terjadi kesalahan pada server backend.' });
  }
});

// ==========================================
// 🌟 RUTE ESTAFET: PABRIK SETOR DP + LOGGING
// ==========================================
router.put('/:id/pay-dp', verifikasiToken, authorizeRoles('pabrik', 'admin'), async (req, res) => {
  try {
    const result = await withBusinessTransaction(async session => {
      const doc = await findById(Escrow, req.params.id, session);
      if (!doc) return null;

      const previousStatus = doc.status;
      if (req.user.role === 'pabrik') doc.pabrik_id = req.user.id;
      doc.status = 'dp_locked';
      await saveDocument(doc, session);

      await ledger.appendAuditLog({
        eventType: 'ESCROW_DP_PAID',
        payload: {
          escrow_id: String(doc._id),
          previous_status: previousStatus,
          status: doc.status
        },
        actorId: req.user.id,
        session
      });
      return doc;
    });
    if (!result) return res.status(404).json({ pesan: 'Data tidak ditemukan' });
    res.json(result);
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal memproses DP', error: error.message });
  }
});

// ==========================================
// 🌟 RUTE ESTAFET: KIOS SERAHKAN PUPUK
// ==========================================
router.put('/:id/deliver-fertilizer', verifikasiToken, authorizeRoles('kios', 'admin'), async (req, res) => {
  try {
    const result = await withBusinessTransaction(async session => {
      const doc = await findById(Escrow, req.params.id, session);
      if (!doc) return null;

      const previousStatus = doc.status;
      if (req.user.role === 'kios') doc.kios_id = req.user.id;
      doc.status = 'pupuk_diserahkan';
      await saveDocument(doc, session);

      await ledger.appendAuditLog({
        eventType: 'ESCROW_FERTILIZER_DELIVERED',
        payload: {
          escrow_id: String(doc._id),
          previous_status: previousStatus,
          status: doc.status
        },
        actorId: req.user.id,
        session
      });
      return doc;
    });
    if (!result) return res.status(404).json({ pesan: 'Data tidak ditemukan' });
    res.json(result);
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal serah pupuk', error: error.message });
  }
});

// ==========================================
// 🌟 RUTE PENUTUPAN KONTRAK
// ==========================================
router.put('/:id/complete', verifikasiToken, authorizeRoles('petani', 'admin'), async (req, res) => {
  try {
    const result = await withBusinessTransaction(async session => {
      const doc = await findById(Escrow, req.params.id, session);
      if (!doc) return null;

      const previousStatus = doc.status;
      doc.status = 'selesai';
      await saveDocument(doc, session);

      await ledger.appendAuditLog({
        eventType: 'ESCROW_COMPLETED',
        payload: {
          escrow_id: String(doc._id),
          previous_status: previousStatus,
          status: doc.status
        },
        actorId: req.user.id,
        session
      });
      return doc;
    });
    if (!result) return res.status(404).json({ pesan: 'Data tidak ditemukan' });
    res.json(result);
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal menutup kontrak', error: error.message });
  }
});

module.exports = router;