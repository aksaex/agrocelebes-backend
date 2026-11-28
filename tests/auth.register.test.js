require('dotenv').config();
process.env.JWT_SECRET = process.env.JWT_SECRET || 'register-test-only';

const { after, before, it } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const User = require('../models/User');
const authRouter = require('../routes/auth');

const originalFindOne = User.findOne;
const originalSave = User.prototype.save;
let server;
let baseUrl;
let registeredUser;
let duplicateEmail;

before(async () => {
  registeredUser = null;
  duplicateEmail = null;
  User.findOne = async filter => filter.email === duplicateEmail ? { _id: 'existing' } : null;
  User.prototype.save = async function saveRegistration() {
    registeredUser = this;
    return this;
  };

  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);
  server = await new Promise((resolve, reject) => {
    const listeningServer = app.listen(0, '127.0.0.1', () => resolve(listeningServer));
    listeningServer.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  User.findOne = originalFindOne;
  User.prototype.save = originalSave;
  if (server && server.listening) await new Promise(resolve => server.close(resolve));
});

async function register(payload) {
  return fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

const validPayload = {
  nama: 'Petani Uji',
  email: 'uji.register@gmail.com',
  password: 'Kuat123!',
  no_hp: '08123456789'
};

it('accepts a boolean consent payload, defaults the role, and stores the default workspace', async () => {
  const response = await register({ ...validPayload, explicit_consent: true });

  assert.equal(response.status, 201);
  assert.equal((await response.json()).pesan, 'Registrasi berhasil! Silakan login.');
  assert.equal(registeredUser.role, 'petani');
  assert.equal(registeredUser.workspace_id, 'KOPDES_LAWALLU');
  assert.deepEqual(registeredUser.explicit_consent.toObject(), {
    disetujui: true,
    waktu: registeredUser.explicit_consent.waktu,
    versi_kebijakan: 'UU-PDP-27-2022-v1'
  });
});

it('returns a clear pesan field when the email is already registered', async () => {
  duplicateEmail = validPayload.email;
  const response = await register(validPayload);
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.pesan, 'Email sudah digunakan!');
});

it('stores consent sent as a simple boolean false without rejecting registration', async () => {
  const response = await register({
    ...validPayload,
    email: 'false-consent@gmail.com',
    no_hp: '08123456790',
    role: 'kud',
    explicit_consent: false
  });

  assert.equal(response.status, 201);
  assert.equal(registeredUser.role, 'kud');
  assert.equal(registeredUser.explicit_consent.disetujui, false);
  assert.equal(registeredUser.explicit_consent.versi_kebijakan, 'UU-PDP-27-2022-v1');
});
