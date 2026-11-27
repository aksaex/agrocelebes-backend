const mongoose = require('mongoose');

const forwardContractSchema = new mongoose.Schema({
  workspace_id: { type: String, required: true, index: true },
  nomor_kontrak: { type: String, required: true, unique: true },
  kopdes_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  pabrik_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  komoditas: { type: String, default: 'Gabah Kering Panen' },
  kuota_ton: { type: Number, default: 30 },
  harga_dasar_kg: { type: Number, default: 6487 },
  buffer_persen: { type: Number, default: 28 },
  luas_inti_ha: { type: Number },
  luas_buffer_ha: { type: Number },
  status: {
    type: String,
    enum: ['draft', 'dp_uploaded', 'input_allocated', 'in_progress', 'harvested', 'settled', 'cancelled'],
    default: 'draft'
  },
  dp_amount_rp: { type: Number, required: true, min: 0 },
  dp_proof_url: { type: String },
  dp_uploaded_at: { type: Date },
  dp_verified_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  dp_verified_at: { type: Date },
  total_alokasi_pupuk_rp: { type: Number, default: 0 },
  total_alokasi_upah_rp: { type: Number, default: 0 },
  tonase_aktual_kg: { type: Number, default: 0 },
  harga_spot_kg: { type: Number, default: 0 },
  harga_final_kg: { type: Number, default: 0 },
  gross_revenue_rp: { type: Number, default: 0 },
  total_deduction_rp: { type: Number, default: 0 },
  platform_fee_rp: { type: Number, default: 0 },
  kopdes_fee_rp: { type: Number, default: 0 },
  net_income_petani_rp: { type: Number, default: 0 },
  total_input_rp: { type: Number, default: 0 },
  input_repaid_rp: { type: Number, default: 0 },
  settlement_mode: { type: String, enum: ['normal', 'gagal_panen_parsial'], default: 'normal' },
  rollover_kuota_kg: { type: Number, default: 0 },
  rollover_pokok_input_rp: { type: Number, default: 0 },
  rollover_interest_rp: { type: Number, default: 0 },
  settlement_idempotency_key: { type: String, select: false },
  tonase_prediksi_lyri_kg: { type: Number, default: 0 },
  mae_tonase: { type: Number, default: 0 },
  settled_at: { type: Date }
}, { timestamps: true });

module.exports = mongoose.models.ForwardContract ||
  mongoose.model('ForwardContract', forwardContractSchema);
