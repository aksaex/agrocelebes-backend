const mongoose = require('mongoose');

const jurnalTaniSchema = new mongoose.Schema({
  workspace_id: { type: String, required: true },
  petani_id: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'User', 
    required: true 
  },
  escrow_id: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'Escrow' 
  },
  jenis_aktivitas: { 
    type: String, 
    enum: ['Pemupukan', 'Pestisida', 'Pengairan', 'Penyiangan', 'Lainnya'],
    required: true 
  },
  detail_kegiatan: { 
    type: String, 
    required: true // Contoh: "Memberikan pupuk Urea 50kg (Organik)"
  },
  foto_bukti: { 
    type: String 
  },
  idempotency_key: { type: String, sparse: true },
  tanggal_kegiatan: { 
    type: Date, 
    default: Date.now 
  }
}, { timestamps: true });

jurnalTaniSchema.index(
  { workspace_id: 1, petani_id: 1, idempotency_key: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotency_key: { $type: 'string' } }
  }
);

module.exports = mongoose.model('JurnalTani', jurnalTaniSchema);