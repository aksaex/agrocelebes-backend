const mongoose = require('mongoose');

const jurnalSchema = new mongoose.Schema({
    workspace_id: { type: String, required: true },
    petani_id: { 
        type: mongoose.Schema.Types.ObjectId, 
        ref: 'User', 
        required: true 
    },
    idempotency_key: { type: String, sparse: true, maxlength: 128 },
    tipe: { 
        type: String, 
        enum: ['kas', 'jadwal'], 
        required: true 
    },
    // INI YANG BARU: Membedakan Pemasukan dan Pengeluaran
    jenis_kas: {
        type: String,
        enum: ['pemasukan', 'pengeluaran'],
        default: 'pengeluaran' // Defaultnya pengeluaran agar data lama tidak error
    },
    tanggal: { 
        type: String, 
        required: true 
    },
    deskripsi: { 
        type: String, 
        required: true 
    },
    nominal: { 
        type: Number, 
        default: 0 
    },
    status_selesai: { 
        type: Boolean, 
        default: false 
    }
}, { timestamps: true });

jurnalSchema.index(
    { workspace_id: 1, petani_id: 1, idempotency_key: 1 },
    {
        unique: true,
        partialFilterExpression: { idempotency_key: { $type: 'string' } }
    }
);

module.exports = mongoose.model('Jurnal', jurnalSchema);