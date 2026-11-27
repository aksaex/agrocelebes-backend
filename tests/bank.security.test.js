require('dotenv').config();

const { after, before, it } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const bankRouter = require('../routes/bank');

const testSecret = 'bank-webhook-unit-test-secret';
const previousSecret = process.env.BANK_WEBHOOK_SECRET;
let server;
let baseUrl;

before(async () => {
  process.env.BANK_WEBHOOK_SECRET = testSecret;
  const app = express();
  app.use(express.json());
  app.use('/api/bank', bankRouter);
  server = await new Promise((resolve, reject) => {
    const listeningServer = app.listen(0, '127.0.0.1', () => resolve(listeningServer));
    listeningServer.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (previousSecret === undefined) delete process.env.BANK_WEBHOOK_SECRET;
  else process.env.BANK_WEBHOOK_SECRET = previousSecret;
  if (server && server.listening) await new Promise(resolve => server.close(resolve));
});

function post(payload, signature) {
  const headers = { 'Content-Type': 'application/json' };
  if (signature) headers['x-bank-signature'] = signature;
  return fetch(`${baseUrl}/api/bank/webhook/dp-received`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  });
}

it('rejects missing and malformed webhook signatures before querying storage', async () => {
  const missing = await post({ virtual_account: 'VA-1', nominal_dibayar: 10 });
  assert.equal(missing.status, 401);

  const malformed = await post({ virtual_account: 'VA-1', nominal_dibayar: 10 }, 'invalid');
  assert.equal(malformed.status, 401);
});

it('rejects webhook requests when the signing secret is unset', async () => {
  delete process.env.BANK_WEBHOOK_SECRET;
  try {
    const payload = { virtual_account: 'VA-1', nominal_dibayar: 10 };
    const signature = bankRouter.createWebhookSignature(payload, testSecret);
    assert.equal((await post(payload, signature)).status, 401);
  } finally {
    process.env.BANK_WEBHOOK_SECRET = testSecret;
  }
});

it('requires nominal_dibayar to be a positive JSON number after HMAC verification', async () => {
  const payload = { virtual_account: 'VA-1', nominal_dibayar: '10' };
  const signature = bankRouter.createWebhookSignature(payload, testSecret);
  const response = await post(payload, signature);
  assert.equal(response.status, 400);
});
