const express = require('express');
const mongoose = require('mongoose');
const crypto = require('node:crypto');
const Escrow = require('../models/Escrow');
const ledger = require('../services/ledger.service');
const { verifikasiToken, authorizeRoles } = require('../middleware/authMiddleware');
const { workspaceFilter } = require('../utils/workspace');

const router = express.Router();

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((result, key) => {
      result[key] = canonicalize(value[key]);
      return result;
    }, {});
  }
  return value;
}

function createWebhookSignature(payload, secret) {
  const signedPayload = { ...payload };
  delete signedPayload.signature;
  return crypto.createHmac('sha256', secret)
    .update(JSON.stringify(canonicalize(signedPayload)))
    .digest('hex');
}

function isValidWebhookSignature(payload, suppliedSignature, secret) {
  if (!secret || typeof suppliedSignature !== 'string') return false;
  const normalized = suppliedSignature.replace(/^sha256=/i, '');
  if (!/^[a-f0-9]{64}$/i.test(normalized)) return false;
  const expected = Buffer.from(createWebhookSignature(payload, secret), 'hex');
  const actual = Buffer.from(normalized, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

// 1. ENDPOINT SIMULASI (BPD SULSELBAR): Menerbitkan Virtual Account (VA)
router.post('/va/create', verifikasiToken, authorizeRoles('pabrik', 'admin'), async (req, res) => {
  try {
    const { escrow_id, jumlah_tagihan } = req.body;
    if (!mongoose.isValidObjectId(escrow_id)) {
      return res.status(400).json({ pesan: 'ID escrow tidak valid.' });
    }

    // Format VA BPD Sulselbar (Kode Prefix Institusi 8888 + Random 8 Digit)
    const vaNumber = `8888${Math.floor(10000000 + Math.random() * 90000000)}`;
    
    // Update data kontrak dengan nomor VA
    const kontrak = await Escrow.findOneAndUpdate(
      workspaceFilter(req, { _id: escrow_id }),
      { virtual_account: vaNumber }, 
      { returnDocument: 'after' }
    );
    if (!kontrak) return res.status(404).json({ pesan: 'Escrow tidak ditemukan.' });

    res.json({ 
      bank: 'BPD Sulselbar', 
      virtual_account: vaNumber, 
      nominal: jumlah_tagihan,
      status: 'AKTIF',
      expiry: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000) // Aktif 7 Hari
    });
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal menghubungi server BPD', error: error.message });
  }
});

// 2. ENDPOINT WEBHOOK (SIMULASI BI-FAST): Menerima Notifikasi Uang Masuk
// Dalam skenario asli, rute ini dipanggil oleh Server Bank BPD, bukan oleh aplikasi kita.
router.post('/webhook/dp-received', async (req, res) => {
  try {
    const payload = req.body || {};
    const signature = req.get('x-bank-signature') || payload.signature;
    if (!isValidWebhookSignature(payload, signature, process.env.BANK_WEBHOOK_SECRET)) {
      return res.status(401).json({ error: 'Signature webhook tidak valid.' });
    }

    const { escrow_id, virtual_account, nominal_dibayar } = payload;
    if (typeof nominal_dibayar !== 'number' || nominal_dibayar <= 0) {
      return res.status(400).json({ error: 'Nominal pembayaran harus berupa angka positif.' });
    }
    if (typeof virtual_account !== 'string' || virtual_account.trim() === '') {
      return res.status(400).json({ error: 'Virtual Account tidak valid.' });
    }

    if (escrow_id !== undefined && !mongoose.isValidObjectId(escrow_id)) {
      return res.status(400).json({ error: 'ID escrow tidak valid' });
    }

    const kontrak = await Escrow.findOne({ virtual_account });
    if (!kontrak) {
      return res.status(404).json({ error: 'Virtual Account tidak ditemukan di sistem' });
    }
    if (escrow_id && String(kontrak._id) !== String(escrow_id)) {
      return res.status(404).json({ error: 'Escrow tidak cocok dengan Virtual Account' });
    }

    const previousStatus = kontrak.status;
    if (previousStatus === 'dp_locked') {
      return res.json({ status: 'already_processed', pesan: 'Notifikasi pembayaran sudah diproses sebelumnya.' });
    }
    if (!['pending', 'verifikasi_lahan'].includes(previousStatus)) {
      return res.status(409).json({ error: 'Status escrow tidak mengizinkan pemrosesan pembayaran.' });
    }

    // Ubah status escrow karena uang DP sudah masuk ke bank (Credit Enhancer Aktif)
    kontrak.status = 'dp_locked';
    kontrak.catatan = `[SISTEM BPD] DP sebesar Rp ${nominal_dibayar.toLocaleString('id-ID')} telah dikonfirmasi masuk.`;
    await kontrak.save();

    // Kunci riwayat transaksi ini ke dalam Audit Trail SHA-256
    await ledger.appendAuditLog({
      eventType: 'BANK_WEBHOOK',
      payload: {
        escrow_id: String(kontrak._id),
        virtual_account,
        nominal_dibayar,
        previous_status: previousStatus,
        status: kontrak.status
      },
      actorId: kontrak.pabrik_id || kontrak.petani_id,
      workspaceId: kontrak.workspace_id
    });

    res.json({ 
      status: 'ok', 
      pesan: 'Notifikasi pembayaran berhasil diproses sistem escrow',
      trigger_saprotan: 'Kios Mitra sekarang dapat merilis pupuk (Closed-Loop)'
    });
  } catch (error) {
    res.status(500).json({ error: 'Webhook gagal diproses' });
  }
});

module.exports = router;
module.exports.createWebhookSignature = createWebhookSignature;