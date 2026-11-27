const express = require('express');
const mongoose = require('mongoose');
const InputAllocation = require('../models/InputAllocation');
const ledger = require('../services/ledger.service');
const { verifikasiToken, authorizeRoles } = require('../middleware/authMiddleware');
const tenantContext = require('../middleware/tenantContext');
const { workspaceFilter } = require('../utils/workspace');

const router = express.Router();
const SAPROTAN_TYPES = ['saprotan_pupuk', 'saprotan_benih'];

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

function isValidProofUrl(value) {
  if (typeof value !== 'string' || value.trim() === '') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

router.get('/pending', verifikasiToken, tenantContext, authorizeRoles('kud', 'admin'), async (req, res) => {
  try {
    const workspaceMatch = req.isAdmin ? {} : { workspace_id: req.workspaceId };
    const allocations = await InputAllocation.find(workspaceFilter(req, {
      status: 'allocated',
      jenis: { $in: SAPROTAN_TYPES }
    })).populate({
      path: 'petani_id',
      select: 'nama role',
      match: workspaceMatch
    }).populate({
      path: 'contract_id',
      select: 'nomor_kontrak komoditas status',
      match: workspaceMatch
    }).sort({ createdAt: 1 }).lean();
    res.json(allocations);
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal mengambil daftar alokasi pending.', error: error.message });
  }
});

router.post('/deliver', verifikasiToken, tenantContext, authorizeRoles('kud', 'admin'), async (req, res) => {
  try {
    const { allocation_id: allocationId, delivery_proof_url: proofUrl, delivery_note: deliveryNote } = req.body;
    if (!mongoose.isValidObjectId(allocationId) || !isValidProofUrl(proofUrl)) {
      return res.status(400).json({ pesan: 'ID alokasi atau URL bukti serah tidak valid.' });
    }
    if (deliveryNote !== undefined && typeof deliveryNote !== 'string') {
      return res.status(400).json({ pesan: 'Catatan serah harus berupa teks.' });
    }

    const result = await withOptionalTransaction(async session => {
      const allocation = await queryWithSession(InputAllocation.findOne(workspaceFilter(req, {
        _id: allocationId
      })), session);
      if (!allocation) return { status: 404 };
      if (!SAPROTAN_TYPES.includes(allocation.jenis)) return { status: 400 };
      if (allocation.status !== 'allocated') return { status: 409 };

      allocation.status = 'delivered';
      allocation.delivered_at = new Date();
      allocation.delivered_by = req.user.id;
      allocation.delivery_proof_url = proofUrl.trim();
      allocation.delivery_note = typeof deliveryNote === 'string' ? deliveryNote.trim() : '';
      await allocation.save(session ? { session } : undefined);

      await ledger.appendAuditLog({
        eventType: 'INPUT_DELIVERED',
        payload: {
          contract_id: String(allocation.contract_id),
          allocation_id: String(allocation._id),
          delivery_proof_url: allocation.delivery_proof_url,
          delivery_note: allocation.delivery_note
        },
        actorId: req.user.id,
        workspaceId: allocation.workspace_id,
        session
      });
      return { allocation };
    });

    if (result.status === 404) return res.status(404).json({ pesan: 'Alokasi tidak ditemukan.' });
    if (result.status === 400) return res.status(400).json({ pesan: 'Alokasi talangan upah tidak diserahkan melalui kios.' });
    if (result.status === 409) return res.status(409).json({ pesan: 'Alokasi sudah tidak berstatus allocated.' });
    res.json({ allocation: result.allocation });
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal mencatat serah input.', error: error.message });
  }
});

module.exports = router;
