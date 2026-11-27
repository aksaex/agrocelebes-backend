const mongoose = require('mongoose');

const inputAllocationSchema = new mongoose.Schema({
  workspace_id: { type: String, required: true, index: true },
  contract_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'ForwardContract',
    required: true,
    index: true
  },
  petani_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  jenis: {
    type: String,
    enum: ['saprotan_pupuk', 'saprotan_benih', 'talangan_upah'],
    required: true
  },
  jumlah_rp: { type: Number, required: true, min: 0 },
  kuantitas_fisik: { type: Number },
  satuan: { type: String, enum: ['kg', 'jam', 'karung', 'liter'], required: true },
  status: {
    type: String,
    enum: ['allocated', 'delivered', 'used', 'settled', 'cancelled'],
    default: 'allocated'
  },
  delivered_at: { type: Date },
  delivered_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  delivery_proof_url: { type: String },
  delivery_note: { type: String }
}, { timestamps: true });

module.exports = mongoose.models.InputAllocation ||
  mongoose.model('InputAllocation', inputAllocationSchema);
