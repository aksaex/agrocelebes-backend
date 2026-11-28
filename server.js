const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const cookieParser = require('cookie-parser');
require('dotenv').config();
const validateEnvironment = require('./utils/validateEnv');

// --- IMPORT SECURITY LIBRARY ---
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const app = express();
validateEnvironment();

// =========================================================================
// 🌟 INITIALIZE MONGOOSE MODELS REGISTRY (PENCEGAH CIRCULAR DEPENDENCY BUG)
// =========================================================================
// Memaksa Node.js memuat skema ke memori global Mongoose saat aplikasi dinyalakan.
require('./models/User');
require('./models/Escrow');
require('./models/Lelang'); // Ditambahkan untuk inisialisasi model lelang
require('./models/AuditLog'); // Ditambahkan untuk inisialisasi model audit
require('./models/ForwardContract');
require('./models/InputAllocation');
require('./models/LogisticsTrip');

// --- WAJIB UNTUK VERCEL: Agar rate limiter membaca IP asli user ---
app.set('trust proxy', 1); 

// --- PASANG PERISAI KEAMANAN ---
app.use(helmet({
  crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" }
}));

// --- KONFIGURASI CORS (Solusi Pasti untuk Vercel & Cookie) ---
const corsOptions = {
    origin: [
        'http://localhost:5173',
        'https://agrocelebes.vercel.app',
        'https://www.agrocelebes.web.id',
        'https://agrocelebes.web.id'
    ],
    credentials: true, // WAJIB TRUE untuk menerima HttpOnly Cookie
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Cookie']
};

app.use(cors(corsOptions));

app.use(express.json());
app.use(cookieParser()); 

// --- ANTI-SPAM (Rate Limiter) ---
const limiter = rateLimit({
    windowMs: 15 * 60 * 1000, 
    max: 150, 
    message: { pesan: 'Terlalu banyak aktivitas. Harap tunggu 15 menit.' }
});
app.use('/api', limiter);

// --- KONEKSI MONGODB (Optimasi Serverless) ---
let connectionPromise;

const connectDB = async () => {
    if (mongoose.connection.readyState === 1) return mongoose.connection;
    if (mongoose.connection.readyState === 2) return mongoose.connection.asPromise();
    if (!process.env.MONGO_URI) {
        throw new Error('MONGO_URI belum dikonfigurasi.');
    }
    if (!connectionPromise) {
        connectionPromise = mongoose.connect(process.env.MONGO_URI, {
            maxPoolSize: 10,
            serverSelectionTimeoutMS: 5000,
            socketTimeoutMS: 45000,
            connectTimeoutMS: 10000,
        }).then(() => {
            console.log('✅ MongoDB Berhasil Terhubung');
            return mongoose.connection;
        }).catch(error => {
            connectionPromise = null;
            throw error;
        });
    }
    return connectionPromise;
};

mongoose.connection.on('disconnected', () => {
    connectionPromise = null;
});

app.use(async (req, res, next) => {
    try {
        await connectDB();
        next();
    } catch (error) {
        console.error('❌ Gagal terhubung ke MongoDB:', error.message);
        res.status(503).json({ pesan: 'Database sementara tidak tersedia. Coba lagi.' });
    }
});

const faseTahunPertamaDisabled = (req, res, next) => {
    if (process.env.ENABLE_BANK_INSURANCE_INTEGRATION === 'true') return next();
    return res.status(403).json({
        pesan: 'Integrasi perbankan BPD/Jasindo dan lelang terbuka dinonaktifkan pada Fase Tahun ke-1 (Anti-Shadow Banking).'
    });
};

const routeMounts = [
    ['/auth', require('./routes/auth')],
    ['/user', require('./routes/user')],
    ['/chat', require('./routes/chatbot')],
    ['/admin', require('./routes/admin')],
    ['/weather', require('./routes/weather')],
    ['/jurnal', require('./routes/jurnal')],
    ['/escrow', require('./routes/escrow')],
    ['/jurnal-tani/:id', require('./routes/jurnalTani')],
    ['/banding', require('./routes/banding')],
    ['/audit', require('./routes/audit')],
    ['/satellite', require('./routes/satellite')],
    ['/bank', require('./routes/bank'), faseTahunPertamaDisabled],
    ['/contracts', require('./routes/contract')],
    ['/logistics', require('./routes/logistics')],
    ['/kios', require('./routes/kios')],
    ['/upload', require('./routes/uploads')],
    ['/uploads', require('./routes/uploads')],
    ['/lelang', require('./routes/lelang'), faseTahunPertamaDisabled]
];

for (const [path, router, ...middleware] of routeMounts) {
    app.use(`/api${path}`, ...middleware, router);
    app.use(`/api/v1${path}`, ...middleware, router);
}

// --- HANDLING UNTUK LOCAL DEVELOPMENT ---
if (!process.env.VERCEL && require.main === module) {
    const PORT = process.env.PORT || 5000;
    app.listen(PORT, () => console.log(`🚀 Server berjalan di port ${PORT}`));
}

// --- WAJIB UNTUK VERCEL ---
module.exports = app;