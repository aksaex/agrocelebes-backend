// config/cloudinary.js
const cloudinary = require('cloudinary').v2;
const { CloudinaryStorage } = require('multer-storage-cloudinary');
const multer = require('multer');
require('dotenv').config();

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

// Storage untuk multer (upload form standar)
const storage = new CloudinaryStorage({
  cloudinary: cloudinary,
  params: {
    folder: 'agrocelebes_komoditas',
    allowed_formats: ['jpg', 'jpeg', 'png', 'webp'],
    transformation: [{ width: 800, height: 800, crop: 'limit' }]
  }
});

const upload = multer({ storage: storage });
const proofUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, callback) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      const error = new Error('File harus berupa gambar JPG, PNG, atau WebP.');
      error.status = 400;
      return callback(error);
    }
    callback(null, true);
  }
});

// 🌟 Pastikan mengekspor cloudinary secara eksplisit
module.exports = { upload, proofUpload, cloudinary };