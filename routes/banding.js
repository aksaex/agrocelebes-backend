const express = require('express');
const mongoose = require('mongoose');
const BandingKud = require('../models/BandingKud');
const Escrow = require('../models/Escrow');
const ledger = require('../services/ledger.service');
const { verifikasiToken, authorizeRoles } = require('../middleware/authMiddleware');
const { workspaceFilter } = require('../utils/workspace');

const router = express.Router();

function isEscrowParticipant(escrow, user) {
  const userId = String(user.id);
  if (user.role === 'petani') {
    return String(escrow.petani_id) === userId;
  }
  if (user.role === 'kud') {
    return escrow.kud_id && String(escrow.kud_id) === userId;
  }
  return user.role === 'admin';
}

router.post('/', verifikasiToken, authorizeRoles('kud', 'petani'), async (req, res) => {
  try {
    const { escrow_id, deskripsi, foto, lat, lng } = req.body;
    const latitude = Number(lat);
    const longitude = Number(lng);
    const hasLatitude = (typeof lat === 'number' || typeof lat === 'string') && String(lat).trim() !== '';
    const hasLongitude = (typeof lng === 'number' || typeof lng === 'string') && String(lng).trim() !== '';

    if (
      !mongoose.isValidObjectId(escrow_id) ||
      typeof deskripsi !== 'string' ||
      deskripsi.trim().length === 0 ||
      typeof foto !== 'string' ||
      foto.trim().length === 0 ||
      !hasLatitude ||
      !hasLongitude ||
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    ) {
      return res.status(400).json({ pesan: 'Data banding atau koordinat tidak valid.' });
    }

    const escrow = await Escrow.findOne(workspaceFilter(req, { _id: escrow_id }));
    if (!escrow) {
      return res.status(404).json({ pesan: 'Escrow tidak ditemukan.' });
    }
    if (!isEscrowParticipant(escrow, req.user)) {
      return res.status(403).json({ pesan: 'Anda tidak berwenang mengajukan banding untuk escrow ini.' });
    }

    const banding = await BandingKud.create({
      workspace_id: req.workspaceId,
      kud_id: escrow.kud_id,
      petani_id: escrow.petani_id,
      escrow_id: escrow._id,
      deskripsi: deskripsi.trim(),
      foto: foto.trim(),
      lat: latitude,
      lng: longitude
    });

    await ledger.appendAuditLog({
      eventType: 'BANDING_SUBMITTED',
      payload: {
        banding_id: String(banding._id),
        escrow_id: String(escrow._id)
      },
      actorId: req.user.id,
      workspaceId: req.workspaceId
    });

    res.status(201).json(banding);
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal menyimpan banding.', error: error.message });
  }
});

router.get(
  '/:escrow_id',
  verifikasiToken,
  authorizeRoles('kud', 'petani', 'admin'),
  async (req, res) => {
    try {
      if (!mongoose.isValidObjectId(req.params.escrow_id)) {
        return res.status(400).json({ pesan: 'ID escrow tidak valid.' });
      }

      const escrow = await Escrow.findOne(workspaceFilter(req, { _id: req.params.escrow_id }));
      if (!escrow) {
        return res.status(404).json({ pesan: 'Escrow tidak ditemukan.' });
      }
      if (!isEscrowParticipant(escrow, req.user)) {
        return res.status(403).json({ pesan: 'Anda tidak berwenang melihat banding escrow ini.' });
      }

      const bandings = await BandingKud.find(workspaceFilter(req, { escrow_id: escrow._id }))
        .sort({ createdAt: -1 })
        .lean();
      res.json(bandings);
    } catch (error) {
      res.status(500).json({ pesan: 'Gagal mengambil daftar banding.', error: error.message });
    }
  }
);

module.exports = router;
