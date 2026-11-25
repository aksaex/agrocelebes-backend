const mongoose = require('mongoose');

const auditLogSchema = new mongoose.Schema({
  signature_sha256: { type: String, required: true },
  previous_hash: { type: String, required: true },
  chain_index: { type: Number, required: true },
  payload_hash: { type: String, required: true },
  event_type: { type: String, required: true },
  timestamp: { type: String, required: true },
  actor_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  workspace_id: { type: String, required: true },
  payload: { type: mongoose.Schema.Types.Mixed, required: true }
}, { timestamps: true, autoIndex: false });

auditLogSchema.index({ chain_index: 1 }, { unique: true });
auditLogSchema.index({ event_type: 1, createdAt: -1 });

module.exports = mongoose.model('AuditLog', auditLogSchema);
