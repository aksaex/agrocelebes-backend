require('dotenv').config();

const { after, before, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const mongoose = require('mongoose');
const AuditLog = require('../models/AuditLog');
const Escrow = require('../models/Escrow');
const bankRouter = require('../routes/bank');
const webhookSecret = 'bank-webhook-integration-secret';
const runMongoIntegration = Boolean(process.env.MONGO_URI) && process.env.SKIP_MONGO_INTEGRATION !== 'true';

describe('Bank webhook MongoDB integration', { skip: !runMongoIntegration }, () => {
  let server;
  let baseUrl;
  let escrowId;
  let virtualAccount;
  const previousWebhookSecret = process.env.BANK_WEBHOOK_SECRET;

  before(async () => {
    process.env.BANK_WEBHOOK_SECRET = webhookSecret;
    await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 10000 });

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
    try {
      if (mongoose.connection.readyState === 1) {
        if (virtualAccount) {
          await AuditLog.deleteMany({
            event_type: 'BANK_WEBHOOK',
            'payload.virtual_account': virtualAccount
          });
        }
        if (escrowId) {
          await Escrow.deleteOne({ _id: escrowId });
        }
      }
    } finally {
      if (previousWebhookSecret === undefined) delete process.env.BANK_WEBHOOK_SECRET;
      else process.env.BANK_WEBHOOK_SECRET = previousWebhookSecret;
      if (server && server.listening) {
        await new Promise(resolve => server.close(resolve));
      }
      await mongoose.disconnect();
    }
  });

  it('records a valid webhook in the audit chain', async () => {
    virtualAccount = `TEST-${crypto.randomUUID()}`;
    const escrow = await Escrow.create({
      workspace_id: 'KOPDES_LAWALLU',
      petani_id: new mongoose.Types.ObjectId(),
      komoditas: 'Webhook integration test',
      tonase: 1,
      nilai_kontrak: 1000,
      virtual_account: virtualAccount
    });
    escrowId = escrow._id;

    const payload = {
      virtual_account: virtualAccount,
      nominal_dibayar: 1000
    };
    payload.signature = bankRouter.createWebhookSignature(payload, webhookSecret);
    const response = await postWebhook(baseUrl, payload);

    assert.equal(response.status, 200);
    const auditCountAfterFirstDelivery = await AuditLog.countDocuments({
      event_type: 'BANK_WEBHOOK',
      'payload.virtual_account': virtualAccount
    });
    const retry = await postWebhook(baseUrl, payload);
    assert.equal(retry.status, 200);
    assert.equal(await AuditLog.countDocuments({
      event_type: 'BANK_WEBHOOK',
      'payload.virtual_account': virtualAccount
    }), auditCountAfterFirstDelivery);
    const auditLog = await AuditLog.findOne().sort({ chain_index: -1 }).lean();
    assert.ok(auditLog);
    assert.equal(auditLog.event_type, 'BANK_WEBHOOK');
    assert.equal(auditLog.payload.virtual_account, virtualAccount);
    assert.ok(auditLog.signature_sha256);

    const previousLog = auditLog.chain_index === 0
      ? null
      : await AuditLog.findOne({ chain_index: auditLog.chain_index - 1 }).lean();
    assert.equal(
      auditLog.chain_index,
      previousLog ? previousLog.chain_index + 1 : 0
    );
  });

  it('returns 400 and does not append an audit record for an invalid escrow_id', async () => {
    const countBefore = await AuditLog.countDocuments({});
    const payload = {
      escrow_id: 'not-a-valid-escrow-id',
      virtual_account: `UNKNOWN-${crypto.randomUUID()}`,
      nominal_dibayar: 1000
    };
    payload.signature = bankRouter.createWebhookSignature(payload, webhookSecret);
    const response = await postWebhook(baseUrl, payload);

    assert.equal(response.status, 400);
    assert.equal(await AuditLog.countDocuments({}), countBefore);
  });

  it('rejects missing or invalid HMAC signatures without changing escrow or ledger', async () => {
    const countBefore = await AuditLog.countDocuments({});
    const response = await postWebhook(baseUrl, {
      virtual_account: `UNKNOWN-${crypto.randomUUID()}`,
      nominal_dibayar: 1000
    });
    assert.equal(response.status, 401);
    assert.equal(await AuditLog.countDocuments({}), countBefore);
  });

  it('requires nominal_dibayar to be a positive JSON number', async () => {
    const payload = {
      virtual_account: `UNKNOWN-${crypto.randomUUID()}`,
      nominal_dibayar: '1000'
    };
    payload.signature = bankRouter.createWebhookSignature(payload, webhookSecret);
    const response = await postWebhook(baseUrl, payload);
    assert.equal(response.status, 400);
  });
});

function postWebhook(baseUrl, payload) {
  return fetch(`${baseUrl}/api/bank/webhook/dp-received`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}
