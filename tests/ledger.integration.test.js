require('dotenv').config();

const { after, before, beforeEach, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const AuditLog = require('../models/AuditLog');
const { appendAuditLog, verifyChain } = require('../services/ledger.service');

function isDedicatedTestDatabase(uri) {
  if (!uri || process.env.RUN_DESTRUCTIVE_LEDGER_TESTS !== 'true') return false;
  try {
    const databaseName = new URL(uri).pathname.replace(/^\//, '');
    return /(^|[_-])test([_-]|$)/i.test(databaseName);
  } catch {
    return false;
  }
}

describe(
  'Ledger MongoDB integration',
  { skip: !isDedicatedTestDatabase(process.env.MONGO_URI) },
  () => {
    before(async () => {
      await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 10000 });
    });

    beforeEach(async () => {
      await AuditLog.deleteMany({});
    });

    after(async () => {
      try {
        if (mongoose.connection.readyState === 1) {
          await AuditLog.deleteMany({});
        }
      } finally {
        await mongoose.disconnect();
      }
    });

    it('appends ten concurrent events with gapless chain indexes and no duplicate-key errors', async () => {
    const actorId = new mongoose.Types.ObjectId();
    const appended = await Promise.all(Array.from({ length: 10 }, (_, index) =>
      appendAuditLog({
        eventType: 'INTEGRATION_PARALLEL',
        payload: { index },
        actorId,
        workspaceId: 'KOPDES_LAWALLU'
      })
    ));

    assert.equal(appended.length, 10);
    assert.ok(appended.every(document => document.signature_sha256));
    const stored = await AuditLog.find({}).sort({ chain_index: 1 }).lean();
    assert.deepEqual(stored.map(document => document.chain_index), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    });

    it('detects a payload modified directly in MongoDB', async () => {
    const actorId = new mongoose.Types.ObjectId();
    await Promise.all(Array.from({ length: 3 }, (_, index) =>
      appendAuditLog({
        eventType: 'INTEGRATION_TAMPER',
        payload: { index },
        actorId,
        workspaceId: 'KOPDES_LAWALLU'
      })
    ));

    await AuditLog.updateOne({ chain_index: 1 }, { $set: { payload: { index: 'tampered' } } });
    const verification = await verifyChain({ fromIndex: 0, toIndex: 2 });

    assert.equal(verification.valid, false);
    assert.equal(verification.broken_at, 1);
    });

    it('keeps unique chain indexes across two concurrent append batches', async () => {
    const actorId = new mongoose.Types.ObjectId();
    const [firstBatch, secondBatch] = await Promise.all([
      Promise.all(Array.from({ length: 5 }, (_, index) =>
        appendAuditLog({
          eventType: 'INTEGRATION_BATCH_A',
          payload: { index },
          actorId,
          workspaceId: 'KOPDES_LAWALLU'
        })
      )),
      Promise.all(Array.from({ length: 5 }, (_, index) =>
        appendAuditLog({
          eventType: 'INTEGRATION_BATCH_B',
          payload: { index },
          actorId,
          workspaceId: 'KOPDES_LAWALLU'
        })
      ))
    ]);

    assert.equal(firstBatch.length + secondBatch.length, 10);
    const stored = await AuditLog.find({}).sort({ chain_index: 1 }).lean();
    const indexes = stored.map(document => document.chain_index);
    assert.deepEqual(indexes, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.equal(new Set(indexes).size, indexes.length);
  });
});
