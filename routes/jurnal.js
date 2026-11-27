const express = require('express');
const router = express.Router();
const Jurnal = require('../models/Jurnal');
const User = require('../models/User');
const { verifikasiToken: auth } = require('../middleware/authMiddleware');
const { hitungLYRI } = require('../services/lyri.service');
const { hitungSkorPortofolio } = require('../utils/portfolioScore');
const { workspaceFilter } = require('../utils/workspace');

function toScore100(normalizedScore) {
    if (normalizedScore === undefined || normalizedScore === null || normalizedScore === '') {
        return undefined;
    }
    return Number(normalizedScore) * 100;
}

async function kirimLYRI(req, res) {
    try {
        const user = await User.findOne(workspaceFilter(req, { _id: req.user.id }))
            .select('profil_lahan lama_berusaha_tani riwayat_panen catatan_keuangan');
        if (!user) {
            return res.status(404).json({ pesan: 'Data pengguna tidak ditemukan.' });
        }

        const faktor = {
            ndviScore: toScore100(user.profil_lahan?.ndvi_score),
            bmkgScore: toScore100(user.profil_lahan?.cuaca_score),
            portofolioScore: hitungSkorPortofolio(user)
        };
        const lyri = hitungLYRI(faktor);
        user.lyri_terakhir = lyri;
        await user.save();

        return res.json({ lyri, faktor });
    } catch (error) {
        return res.status(500).json({ pesan: 'Gagal menghitung LYRI.', error: error.message });
    }
}
// 1. AMBIL SEMUA DATA JURNAL MILIK PETANI YANG LOGIN
router.get('/', auth, async (req, res) => {
    try {
        const filter = req.isAdmin ? {} : { petani_id: req.user.id };
        const data = await Jurnal.find(workspaceFilter(req, filter)).sort({ tanggal: -1 });
        res.json(data);
    } catch (error) {
        res.status(500).json({ pesan: 'Gagal mengambil data jurnal' });
    }
});

// 2. TAMBAH CATATAN BARU (KAS / JADWAL)
router.post('/', auth, async (req, res) => {
    try {
        if (req.isAdmin) {
            return res.status(400).json({ pesan: 'Admin harus memiliki konteks workspace untuk membuat jurnal.' });
        }
        const idempotencyKey = req.body.idempotency_key;
        if (idempotencyKey !== undefined &&
            (typeof idempotencyKey !== 'string' ||
                idempotencyKey.trim() === '' ||
                idempotencyKey.length > 128)) {
            return res.status(400).json({ pesan: 'idempotency_key harus berupa teks yang valid.' });
        }
        if (idempotencyKey) {
            const existing = await Jurnal.findOne({
                workspace_id: req.workspaceId,
                petani_id: req.user.id,
                idempotency_key: idempotencyKey
            });
            if (existing) return res.status(200).json(existing);
        }
        const newJurnal = new Jurnal({
            ...req.body,
            petani_id: req.user.id,
            workspace_id: req.workspaceId,
            ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {})
        });
        await newJurnal.save();
        res.status(201).json(newJurnal);
    } catch (error) {
        if (error.code === 11000 && req.body.idempotency_key) {
            const existing = await Jurnal.findOne({
                workspace_id: req.workspaceId,
                petani_id: req.user.id,
                idempotency_key: req.body.idempotency_key
            });
            if (existing) return res.status(200).json(existing);
        }
        res.status(500).json({ pesan: 'Gagal menyimpan catatan' });
    }
});

// 3. UPDATE STATUS JADWAL (Selesai / Belum)
router.put('/:id', auth, async (req, res) => {
    try {
        const updates = { ...req.body };
        delete updates.workspace_id;
        delete updates.petani_id;
        delete updates.idempotency_key;
        const updated = await Jurnal.findOneAndUpdate(
            workspaceFilter(req, {
                _id: req.params.id,
                ...(req.isAdmin ? {} : { petani_id: req.user.id })
            }),
            updates,
            { returnDocument: 'after', runValidators: true }
        );
        if (!updated) return res.status(404).json({ pesan: 'Catatan tidak ditemukan.' });
        res.json(updated);
    } catch (error) {
        res.status(500).json({ pesan: 'Gagal mengupdate catatan' });
    }
});

// 4. HAPUS CATATAN
router.delete('/:id', auth, async (req, res) => {
    try {
        const deleted = await Jurnal.findOneAndDelete(workspaceFilter(req, {
            _id: req.params.id,
            ...(req.isAdmin ? {} : { petani_id: req.user.id })
        }));
        if (!deleted) return res.status(404).json({ pesan: 'Catatan tidak ditemukan.' });
        res.json({ pesan: 'Catatan berhasil dihapus' });
    } catch (error) {
        res.status(500).json({ pesan: 'Gagal menghapus catatan' });
    }
});

router.get('/lyri/me', auth, kirimLYRI);
router.get('/agro-score/me', auth, kirimLYRI);

module.exports = router;