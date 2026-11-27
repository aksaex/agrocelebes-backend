# ⚙️ AgroCelebes - Backend (RESTful API)

Ini adalah repositori inti (otak) dari sistem AgroCelebes. Backend ini bertugas mengelola logika bisnis, autentikasi tingkat tinggi, integrasi *Artificial Intelligence*, dan penyimpanan data *Cloud*.

## 🛡️ Keunggulan & Keamanan Arsitektur
- **Keamanan Enterprise (HttpOnly Cookie):** Kami tidak menggunakan *localStorage* untuk menyimpan Token JWT demi mencegah serangan XSS. Token dienkripsi dan disimpan otomatis di *HttpOnly Cookie*.
- **Integrasi LLM AI (Gemini 2.5 Flash):** Sistem merakit *prompt* berlogat lokal, menyimpan memori percakapan, dan menganalisis gambar tanaman (*Vision*) secara asinkron.
- **Anti-Ghost Image Storage:** Menggunakan `Multer` dan API `Cloudinary` untuk mengelola foto. Sistem akan mendeteksi dan menghapus foto dari *cloud* jika produk/user dihapus, menjaga *database* tetap efisien.
- **Proteksi Kuota (Rate Limiting):** API dibekali logika pembatasan hit harian (kuota AI) dan pembatasan percobaan *login/register* untuk mencegah serangan DDoS atau *Spam Bot*.

## 🛠️ Teknologi yang Digunakan
- **Runtime:** Node.js
- **Framework:** Express.js
- **Database:** MongoDB Atlas + Mongoose ORM
- **Security:** JSON Web Token (JWT), bcrypt.js, Cookie-Parser, CORS.
- **Cloud Storage:** Cloudinary
- **AI Integrasi:** `@google/generative-ai`

## ⚙️ Cara Menjalankan Server Lokal

1. **Clone repositori ini:**
   ```bash
   git clone [https://github.com/aksaex/agrocelebes-backend.git](https://github.com/aksaex/agrocelebes-backend.git)
   cd agrocelebes-backend
   ```

## PENTING: Index Bootstrap

Model `AuditLog` menggunakan `autoIndex: false` untuk mencegah pembuatan index otomatis di production. Setelah fresh clone atau reset database, WAJIB jalankan:

```bash
node scripts/syncIndexes.js
```

## Fase Tahun ke-1: integrasi dinonaktifkan

Rute `/api/bank` dan `/api/lelang` (serta alias `/api/v1/bank` dan `/api/v1/lelang`) mengembalikan HTTP 403 secara default. Aktifkan hanya pada lingkungan yang memang disetujui dengan `ENABLE_BANK_INSURANCE_INTEGRATION=true`. Webhook pembayaran juga wajib memakai `BANK_WEBHOOK_SECRET`; signature HMAC-SHA256 dihitung dari JSON payload dengan kunci diurutkan dan properti `signature` dikeluarkan, lalu dikirim melalui header `X-Bank-Signature` atau properti body `signature`.

Rute API utama tersedia pada prefix `/api/v1/` sebagai alias kompatibilitas klien; autentikasi dan isolasi workspace tetap berlaku.
