const mongoose = require('mongoose');

const logisticsTripSchema = new mongoose.Schema({
  workspace_id: { type: String, required: true, index: true },
  contract_id: { type: mongoose.Schema.Types.ObjectId, ref: 'ForwardContract', required: true },
  kopdes_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  nomor_surat_jalan: { type: String, required: true, trim: true },
  nama_supir: { type: String, required: true, trim: true },
  plat_kendaraan: { type: String, required: true, trim: true },
  koridor_rute: { type: String, required: true, trim: true },
  tarif_flat_per_ton: { type: Number, required: true, min: 0 },
  estimasi_tonase: { type: Number, required: true, min: 0 },
  status: {
    type: String,
    enum: ['scheduled', 'in_transit', 'delivered'],
    default: 'scheduled'
  },
  waktu_berangkat: { type: Date },
  waktu_tiba: { type: Date }
}, { timestamps: true });

logisticsTripSchema.index(
  { workspace_id: 1, nomor_surat_jalan: 1 },
  { unique: true }
);

module.exports = mongoose.models.LogisticsTrip ||
  mongoose.model('LogisticsTrip', logisticsTripSchema);
