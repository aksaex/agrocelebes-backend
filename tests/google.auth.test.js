require('dotenv').config();
process.env.JWT_SECRET = process.env.JWT_SECRET || 'google-auth-test-only';

const { after, before, it } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const User = require('../models/User');
const authRouter = require('../routes/auth');

const originalFindOne = User.findOne;
const originalFetch = global.fetch;
let server;
let baseUrl;
let savedUser;

before(async () => {
  savedUser = null;
  const user = {
    _id: '507f1f77bcf86cd799439011',
    nama: 'Google Farmer',
    email: 'farmer@example.test',
    role: 'kopdes',
    workspace_id: null,
    no_hp: '080012345678',
    alamat: 'Lawallu',
    nama_perusahaan: '',
    save: async function () {
      savedUser = { role: this.role, workspace_id: this.workspace_id };
    }
  };
  User.findOne = async () => user;
  global.fetch = async (input, options) => {
    if (String(input).startsWith('https://www.googleapis.com/oauth2/v3/userinfo')) {
      return {
        ok: true,
        json: async () => ({
          email: 'farmer@example.test',
          name: 'Google Farmer',
          picture: 'https://example.test/avatar.png'
        })
      };
    }
    return originalFetch(input, options);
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
  global.fetch = originalFetch;
  if (server && server.listening) await new Promise(resolve => server.close(resolve));
});

it('normalizes legacy Google account role and assigns the default workspace on login', async () => {
  const response = await fetch(`${baseUrl}/api/auth/google`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ access_token: 'google-access-token' })
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.user.role, 'kud');
  assert.equal(body.user.workspace_id, 'KOPDES_LAWALLU');
  assert.deepEqual(savedUser, {
    role: 'kud',
    workspace_id: 'KOPDES_LAWALLU'
  });
});
