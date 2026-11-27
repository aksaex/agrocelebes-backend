require('dotenv').config();

const { after, before, it } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const originalConnect = mongoose.connect;
const originalNodeEnv = process.env.NODE_ENV;
const originalMongoUri = process.env.MONGO_URI;
const originalJwtSecret = process.env.JWT_SECRET;
const originalFeatureFlag = process.env.ENABLE_BANK_INSURANCE_INTEGRATION;
let server;
let baseUrl;

before(async () => {
  process.env.NODE_ENV = 'production';
  process.env.MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1/agrocelebes_test';
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'api-version-test-secret';
  process.env.ENABLE_BANK_INSURANCE_INTEGRATION = 'false';
  mongoose.connect = async () => ({ connections: [{ readyState: 1 }] });

  const app = require('../server');
  server = await new Promise((resolve, reject) => {
    const listeningServer = app.listen(0, '127.0.0.1', () => resolve(listeningServer));
    listeningServer.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  mongoose.connect = originalConnect;
  for (const [key, value] of [
    ['NODE_ENV', originalNodeEnv],
    ['MONGO_URI', originalMongoUri],
    ['JWT_SECRET', originalJwtSecret],
    ['ENABLE_BANK_INSURANCE_INTEGRATION', originalFeatureFlag]
  ]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (server && server.listening) await new Promise(resolve => server.close(resolve));
});

it('serves the same authenticated route under /api and /api/v1', async () => {
  const legacy = await fetch(`${baseUrl}/api/auth/me`);
  const versioned = await fetch(`${baseUrl}/api/v1/auth/me`);
  assert.equal(legacy.status, 401);
  assert.equal(versioned.status, 401);
});

it('disables bank and open-auction routes on both API prefixes by default', async () => {
  const expectedMessage = 'Integrasi perbankan BPD/Jasindo dan lelang terbuka dinonaktifkan pada Fase Tahun ke-1 (Anti-Shadow Banking).';
  for (const path of [
    '/api/bank/webhook/dp-received',
    '/api/v1/bank/webhook/dp-received',
    '/api/lelang',
    '/api/v1/lelang'
  ]) {
    const response = await fetch(`${baseUrl}${path}`);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).pesan, expectedMessage);
  }
});
