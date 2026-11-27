require('dotenv').config();
process.env.JWT_SECRET = process.env.JWT_SECRET || 'uploads-test-only';

const { after, before, it } = require('node:test');
const assert = require('node:assert/strict');
const { Writable } = require('node:stream');
const express = require('express');
const jwt = require('jsonwebtoken');
const { cloudinary } = require('../config/cloudinary');
const uploadsRouter = require('../routes/uploads');

let server;
let baseUrl;
const originalUploadStream = cloudinary.uploader.upload_stream;

before(async () => {
  const app = express();
  app.use('/api/uploads', uploadsRouter);
  app.use('/api/upload', uploadsRouter);
  server = await new Promise((resolve, reject) => {
    const listeningServer = app.listen(0, '127.0.0.1', () => resolve(listeningServer));
    listeningServer.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  cloudinary.uploader.upload_stream = originalUploadStream;
  if (server && server.listening) {
    await new Promise(resolve => server.close(resolve));
  }
});

function authHeaders() {
  const token = jwt.sign({
    id: '507f1f77bcf86cd799439011',
    role: 'kios',
    workspace_id: 'KOPDES_LAWALLU'
  }, process.env.JWT_SECRET);
  return { Authorization: `Bearer ${token}` };
}

it('rejects upload requests without an image file', async () => {
  const response = await fetch(`${baseUrl}/api/upload/bukti`, {
    method: 'POST',
    headers: authHeaders()
  });

  assert.equal(response.status, 400);
  assert.match((await response.json()).pesan, /Pilih file gambar/);
});

it('rejects non-image file types before calling Cloudinary', async () => {
  const form = new FormData();
  form.append('image', new Blob(['not an image'], { type: 'text/plain' }), 'notes.txt');
  const response = await fetch(`${baseUrl}/api/upload/bukti`, {
    method: 'POST',
    headers: authHeaders(),
    body: form
  });

  assert.equal(response.status, 400);
  assert.match((await response.json()).pesan, /gambar JPG, PNG, atau WebP/);
});

it('uploads an accepted image through the Cloudinary stream and returns its secure URL', async () => {
  let uploadOptions;
  cloudinary.uploader.upload_stream = (options, callback) => {
    uploadOptions = options;
    return new Writable({
      write(_chunk, _encoding, done) {
        done();
      },
      final(done) {
        callback(null, {
          secure_url: 'https://res.cloudinary.com/demo/image/upload/proof.png',
          public_id: 'agrocelebes_bukti_lapangan/proof'
        });
        done();
      }
    });
  };

  const form = new FormData();
  form.append('image', new Blob([Buffer.from('test-image')], { type: 'image/png' }), 'proof.png');
  const response = await fetch(`${baseUrl}/api/upload/bukti`, {
    method: 'POST',
    headers: authHeaders(),
    body: form
  });
  const responseBody = await response.json();

  assert.equal(response.status, 201);
  assert.equal(responseBody.url, 'https://res.cloudinary.com/demo/image/upload/proof.png');
  assert.equal(responseBody.public_id, 'agrocelebes_bukti_lapangan/proof');
  assert.equal(uploadOptions.folder, 'agrocelebes_bukti_lapangan');
  assert.equal(uploadOptions.resource_type, 'image');
});
