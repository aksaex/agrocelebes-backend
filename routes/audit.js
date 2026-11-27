const express = require('express');
const mongoose = require('mongoose');
const AuditLog = require('../models/AuditLog');
const ledger = require('../services/ledger.service');
const { verifikasiToken, authorizeRoles } = require('../middleware/authMiddleware');
const { normalizeRole } = require('../utils/roles');

const router = express.Router();

function parseIndex(value) {
  if (value === undefined) {
    return { valid: true, value: undefined };
  }
  const parsed = Number(value);
  return {
    valid: Number.isSafeInteger(parsed) && parsed >= 0,
    value: parsed
  };
}

function parseIsoDate(value) {
  if (value === undefined) {
    return { valid: true, value: undefined };
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return { valid: false, value: undefined };
  }
  return { valid: true, value: date.toISOString() };
}

router.get('/verify', verifikasiToken, authorizeRoles('admin'), async (req, res) => {
  const from = parseIndex(req.query.fromIndex);
  const to = parseIndex(req.query.toIndex);
  if (!from.valid || !to.valid || (from.value !== undefined && to.value !== undefined && from.value > to.value)) {
    return res.status(400).json({ pesan: 'Rentang chain_index tidak valid.' });
  }

  try {
    const verification = await ledger.verifyChain({
      fromIndex: from.value,
      toIndex: to.value
    });
    res.json(verification);
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal memverifikasi audit chain.', error: error.message });
  }
});

router.get(['/logs', '/log'], verifikasiToken, authorizeRoles('admin'), async (req, res) => {
  const from = parseIsoDate(req.query.from);
  const to = parseIsoDate(req.query.to);
  const page = req.query.page === undefined ? 1 : Number(req.query.page);
  const requestedLimit = req.query.limit === undefined ? 50 : Number(req.query.limit);

  if (
    !from.valid ||
    !to.valid ||
    (from.value && to.value && from.value > to.value) ||
    !Number.isInteger(requestedLimit) ||
    requestedLimit < 1 ||
    !Number.isInteger(page) ||
    page < 1 ||
    (req.query.actor_id && !mongoose.isValidObjectId(req.query.actor_id))
  ) {
    return res.status(400).json({ pesan: 'Filter audit log tidak valid.' });
  }

  const filter = {};
  if (req.query.workspace_id) {
    filter.workspace_id = String(req.query.workspace_id);
  }
  if (req.query.event_type) {
    filter.event_type = String(req.query.event_type);
  }
  if (req.query.actor_id) {
    filter.actor_id = req.query.actor_id;
  }
  if (from.value || to.value) {
    filter.timestamp = {};
    if (from.value) filter.timestamp.$gte = from.value;
    if (to.value) filter.timestamp.$lte = to.value;
  }

  try {
    const limit = Math.min(requestedLimit, 100);
    const [records, total] = await Promise.all([
      AuditLog.find(filter)
        .sort({ chain_index: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate('actor_id', 'nama role')
        .lean(),
      AuditLog.countDocuments(filter)
    ]);
    const logs = records.map(log => ({
      ...log,
      actor_id: log.actor_id
        ? { ...log.actor_id, role: normalizeRole(log.actor_id.role) }
        : null
    }));
    res.json({
      logs,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
    });
  } catch (error) {
    res.status(500).json({ pesan: 'Gagal mengambil audit log.', error: error.message });
  }
});

module.exports = router;
