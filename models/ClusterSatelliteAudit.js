const mongoose = require('mongoose');

const weeklyProjectionSchema = new mongoose.Schema({
  minggu_panen: { type: String, required: true },
  luas_ha: { type: Number, required: true, min: 0 },
  proyeksi_tonase: { type: Number, required: true, min: 0 },
  jumlah_petani: { type: Number, required: true, min: 0 }
}, { _id: false });

const anomalySchema = new mongoose.Schema({
  petani_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  skor_sebelumnya: { type: Number, required: true },
  skor_terbaru: { type: Number, required: true },
  penurunan_skor: { type: Number, required: true }
}, { _id: false });

const clusterSatelliteAuditSchema = new mongoose.Schema({
  workspace_id: { type: String, required: true, index: true },
  kopdes_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  actor_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  executed_at: { type: Date, required: true, default: Date.now },
  jumlah_petani: { type: Number, required: true, min: 0 },
  jumlah_berhasil: { type: Number, required: true, min: 0 },
  jumlah_ditolak: { type: Number, required: true, min: 0 },
  jumlah_anomali: { type: Number, required: true, min: 0 },
  luas_inti_ha: { type: Number, required: true, min: 0 },
  luas_buffer_ha: { type: Number, required: true, min: 0 },
  rasio_buffer_persen: { type: Number },
  memenuhi_buffer_28: { type: Boolean, required: true },
  proyeksi_mingguan: { type: [weeklyProjectionSchema], default: [] },
  anomali: { type: [anomalySchema], default: [] }
}, { timestamps: true });

module.exports = mongoose.models.ClusterSatelliteAudit ||
  mongoose.model('ClusterSatelliteAudit', clusterSatelliteAuditSchema);
