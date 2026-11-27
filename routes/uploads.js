const express = require('express');
const { verifikasiToken, authorizeRoles } = require('../middleware/authMiddleware');
const { cloudinary, proofUpload } = require('../config/cloudinary');

const router = express.Router();
const proofUploadMiddleware = (req, res, next) => {
  proofUpload.single('image')(req, res, error => {
    if (error) {
      const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : (error.status || 400);
      return res.status(status).json({ pesan: error.message });
    }
    next();
  });
};

router.post(
  ['/image', '/bukti'],
  verifikasiToken,
  authorizeRoles('admin', 'kud', 'petani', 'pabrik'),
  proofUploadMiddleware,
  async (req, res) => {
    if (!req.file) {
      return res.status(400).json({ pesan: 'Pilih file gambar untuk diunggah.' });
    }

    try {
      const result = await new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream({
          folder: 'agrocelebes_bukti_lapangan',
          resource_type: 'image',
          allowed_formats: ['jpg', 'jpeg', 'png', 'webp'],
          transformation: [{ width: 1600, height: 1600, crop: 'limit' }]
        }, (error, uploaded) => error ? reject(error) : resolve(uploaded));
        stream.end(req.file.buffer);
      });

      res.status(201).json({ url: result.secure_url, public_id: result.public_id });
    } catch (error) {
      console.error('Cloudinary proof upload failed:', error.message);
      res.status(502).json({ pesan: 'Gagal mengunggah gambar ke Cloudinary.' });
    }
  }
);

module.exports = router;
