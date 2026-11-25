const mongoose = require('mongoose');

const bandingKudSchema = new mongoose.Schema({
  workspace_id: { type: String, required: true },
  kud_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  petani_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  escrow_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Escrow', required: true },
  jenis_sengketa: {
    type: String,
    enum: ['Koreksi_Satelit_NDVI', 'Gagal_Panen_Puso', 'Ketidaksesuaian_Tonase']
  },
  alasan_koreksi: { type: String },
  deskripsi: { type: String, required: true },
  foto: { type: String, required: true },
  lat: { type: Number, required: true },
  lng: { type: Number, required: true },
  data_lama: { type: Object },
  data_baru_manual: { type: Object },
  status: { type: String, enum: ['diajukan', 'disetujui_sistem', 'ditolak'], default: 'diajukan' },
  signature_sha256: { type: String } // Sertifikat Append-Only
}, { timestamps: true });

module.exports = mongoose.model('BandingKud', bandingKudSchema);