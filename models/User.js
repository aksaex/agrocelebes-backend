const mongoose = require('mongoose');
const { normalizeRole } = require('../utils/roles');

const userSchema = new mongoose.Schema({
  nama: {
    type: String,
    required: true,
  },
  email: {
    type: String,
    required: true,
    unique: true,
  },
  password: {
    type: String,
    required: true,
  },
  role: {
    type: String,
    enum: ['petani', 'kud', 'pabrik', 'admin'],
    required: true,
  },
  workspace_id: {
    type: String,
    required: function () { return this.role !== 'admin'; },
    default: function () { return this.role === 'admin' ? null : undefined; }
  },
  kopdes_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  no_hp: {
    type: String,
    default: null,
  },
  alamat: {
    type: String,
    default: 'Belum diatur',
  },
  nama_perusahaan: {
    type: String,
    default: '',
  },
  koordinat_lokasi: {
    lat: { type: Number, default: null },
    lng: { type: Number, default: null }
  },
  geotag_idempotency_keys: { type: [String], default: [] },
  lahan_polygon: {
    type: { type: String, enum: ['Polygon'], default: 'Polygon' },
    coordinates: { type: [[[Number]]], default: undefined }
  },
  status_klaster: {
    type: String,
    enum: ['inti', 'cadangan_buffer'],
    default: 'inti'
  },
  explicit_consent: {
    disetujui: { type: Boolean, default: false },
    waktu: { type: Date },
    versi_kebijakan: { type: String, default: 'UU-PDP-27-2022-v1' }
  },
  profil_lahan: {
    status_lahan: { type: String, default: 'belum diverifikasi' },
    luas_lahan_ha: { type: Number, default: 0 },
    ndvi_score: { type: Number, default: null },
    cuaca_score: { type: Number, default: null }
  },
  lyri_terakhir: {
    skor_akhir: { type: Number, min: 0, max: 100 },
    ndvi: { type: Number },
    evi: { type: Number },
    sar_vv_vh: {
      vv: { type: Number },
      vh: { type: Number },
      ratio: { type: Number }
    },
    bmkg_score: { type: Number, min: 0, max: 100 },
    portofolio_score: { type: Number, min: 0, max: 100 },
    proyeksi_tonase_ha: { type: Number, min: 0 },
    updated_at: { type: Date },
    sumber_data: { type: String },
    breakdown: {
      vegetasi: { type: Number, min: 0, max: 100 },
      agroklimat: { type: Number, min: 0, max: 100 },
      portofolio: { type: Number, min: 0, max: 100 }
    }
  },

  // =====================================================================
  // PORTOFOLIO PETANI (Menjawab kritik juri: rekam jejak & kredibilitas)
  // Penjelasan Juri: "Kami tidak hanya menilai lahan hari ini lewat satelit,
  // tapi juga pengalaman bertani dan riwayat panen sebagai bukti track record."
  // =====================================================================
  lama_berusaha_tani: {
    type: Number,
    default: 0 // Satuan: tahun
  },
  riwayat_panen: [{
    musim: { type: String, default: '' },       // Contoh: "2025/2026 - Musim Gadu"
    volume_ton: { type: Number, default: 0 },
    kualitas: { type: String, default: '' },     // Contoh: "Premium", "Medium"
    contract_id: { type: String },
    tanggal_panen: { type: Date },
    komoditas: { type: String },
    tonase_aktual_kg: { type: Number },
    harga_final_kg: { type: Number },
    status_terpenuhi: { type: Boolean }
  }],

  // =====================================================================
  // CATATAN KEUANGAN (Menjawab kritik juri: transparansi arus kas petani)
  // =====================================================================
  catatan_keuangan: [{
    tanggal: { type: Date, default: Date.now },
    jenis_transaksi: { type: String, default: '' }, // Contoh: "Pembelian Pupuk"
    nominal: { type: Number, default: 0 },
    status_lunas: { type: Boolean, default: false },
    contract_id: { type: String },
    pokok_input_rp: { type: Number, default: 0 }
  }]
}, { timestamps: true });

userSchema.pre('validate', function normalizeLegacyUserRole() {
  const normalizedRole = normalizeRole(this.role);
  if (normalizedRole) this.role = normalizedRole;
});

// PEMBERSIHAN EKSPOR: Cek registry Mongoose terlebih dahulu untuk mencegah overwrite/circular dependency
module.exports = mongoose.models.User || mongoose.model('User', userSchema);