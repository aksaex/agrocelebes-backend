const express = require('express');
const mongoose = require('mongoose');
const Escrow = require('../models/Escrow');
const JurnalTani = require('../models/JurnalTani');
const AuditLog = require('../models/AuditLog');
const ledger = require('../services/ledger.service');
const { verifikasiToken, authorizeRoles } = require('../middleware/authMiddleware');
const { workspaceFilter } = require('../utils/workspace');

const router = express.Router({ mergeParams: true });
const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTIVITY_MAP = {
  Pemupukan: 'Pemupukan',
  'Penyemprotan Hama': 'Pestisida',
  Pengairan: 'Pengairan',
  'Pengairan Irigasi': 'Pengairan',
  Penyiangan: 'Penyiangan',
  'Penyiangan Gulma': 'Penyiangan',
  Pestisida: 'Pestisida',
  Lainnya: 'Lainnya'
};

function serializeJournal(record) {
  const journal = typeof record.toObject === 'function' ? record.toObject() : record;
  return {
    ...journal,
    aktivitas: journal.jenis_aktivitas,
    catatan: journal.detail_kegiatan,
    tanggal: journal.tanggal_kegiatan,
    diverifikasi_kud: false
  };
}

async function findEscrow(req) {
  if (!mongoose.isValidObjectId(req.params.id)) return null;
  const escrow = await Escrow.findOne(workspaceFilter(req, { _id: req.params.id }));
  if (!escrow) return null;
  if (!req.isAdmin && req.user.role === 'petani' && String(escrow.petani_id) !== String(req.user.id)) {
    return null;
  }
  return escrow;
}

async function ensureAuditEntry(journal, escrow, idempotencyKey, req) {
  const existingAudit = await AuditLog.findOne({
    workspace_id: escrow.workspace_id,
    event_type: 'GAP_ACTIVITY_LOGGED',
    'payload.idempotency_key': idempotencyKey
  }).lean();
  if (existingAudit) return;

  await ledger.appendAuditLog({
    eventType: 'GAP_ACTIVITY_LOGGED',
    payload: {
      journal_id: String(journal._id),
      escrow_id: String(escrow._id),
      jenis_aktivitas: journal.jenis_aktivitas,
      idempotency_key: idempotencyKey
    },
    actorId: req.user.id,
    workspaceId: escrow.workspace_id
  });
}

router.get(
  '/',
  verifikasiToken,
  authorizeRoles('petani', 'kud', 'pabrik', 'admin'),
  async (req, res) => {
    try {
      const escrow = await findEscrow(req);
      if (!escrow) return res.status(404).json({ pesan: 'Kontrak tidak ditemukan.' });

      const records = await JurnalTani.find(workspaceFilter(req, {
        escrow_id: escrow._id
      })).sort({ tanggal_kegiatan: -1, _id: -1 }).lean();
      res.json(records.map(serializeJournal));
    } catch (error) {
      res.status(500).json({ pesan: 'Gagal mengambil jurnal budidaya.', error: error.message });
    }
  }
);

router.post(
  '/',
  verifikasiToken,
  authorizeRoles('petani', 'admin'),
  async (req, res) => {
    try {
      const escrow = await findEscrow(req);
      if (!escrow) return res.status(404).json({ pesan: 'Kontrak tidak ditemukan.' });

      const { aktivitas, catatan, foto_bukti, idempotency_key: idempotencyKey } = req.body;
      if (
        typeof idempotencyKey !== 'string' ||
        !UUID_V4_PATTERN.test(idempotencyKey) ||
        !ACTIVITY_MAP[aktivitas] ||
        typeof catatan !== 'string' ||
        !catatan.trim() ||
        (foto_bukti !== undefined && typeof foto_bukti !== 'string')
      ) {
        return res.status(400).json({ pesan: 'Aktivitas, catatan, foto, dan idempotency_key UUID v4 tidak valid.' });
      }

      const journalFilter = workspaceFilter(req, {
        workspace_id: escrow.workspace_id,
        petani_id: req.user.id,
        idempotency_key: idempotencyKey
      });
      const existing = await JurnalTani.findOne(journalFilter);
      if (existing) {
        await ensureAuditEntry(existing, escrow, idempotencyKey, req);
        return res.status(200).json(serializeJournal(existing));
      }

      let journal;
      try {
        journal = await JurnalTani.create({
          workspace_id: escrow.workspace_id,
          petani_id: req.user.id,
          escrow_id: escrow._id,
          jenis_aktivitas: ACTIVITY_MAP[aktivitas],
          detail_kegiatan: catatan.trim(),
          ...(foto_bukti ? { foto_bukti } : {}),
          idempotency_key: idempotencyKey
        });
      } catch (error) {
        if (error.code !== 11000) throw error;
        const duplicate = await JurnalTani.findOne(journalFilter);
        if (duplicate) {
          await ensureAuditEntry(duplicate, escrow, idempotencyKey, req);
          return res.status(200).json(serializeJournal(duplicate));
        }
        throw error;
      }

      await ensureAuditEntry(journal, escrow, idempotencyKey, req);

      res.status(201).json(serializeJournal(journal));
    } catch (error) {
      res.status(500).json({ pesan: 'Gagal menyimpan jurnal budidaya.', error: error.message });
    }
  }
);

module.exports = router;
