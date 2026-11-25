const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const AuditLog = require('../models/AuditLog');
const { appendAuditLog, verifyChain } = require('../services/ledger.service');

const originalFindOne = AuditLog.findOne;
const originalFind = AuditLog.find;
const originalCreate = AuditLog.create;
let documents;

function makeQuery(resolve) {
  const query = {
    sort() {
      return this;
    },
    session() {
      return this;
    },
    exec: resolve
  };
  return query;
}

function installInMemoryAuditLog() {
  documents = [];
  AuditLog.findOne = filter => makeQuery(async () => {
    if (filter && filter.chain_index !== undefined) {
      return documents.find(document => document.chain_index === filter.chain_index) || null;
    }

    return documents
      .slice()
      .sort((left, right) => right.chain_index - left.chain_index)[0] || null;
  });
  AuditLog.find = filter => makeQuery(async () => {
    let matchingDocuments = documents.slice();
    if (filter && filter.chain_index) {
      matchingDocuments = matchingDocuments.filter(document => {
        const index = document.chain_index;
        return (filter.chain_index.$gte === undefined || index >= filter.chain_index.$gte) &&
          (filter.chain_index.$lte === undefined || index <= filter.chain_index.$lte);
      });
    }
    return matchingDocuments.sort((left, right) => left.chain_index - right.chain_index);
  });
  AuditLog.create = async entries => {
    const created = [];
    for (const entry of entries) {
      if (documents.some(document => document.chain_index === entry.chain_index)) {
        const duplicateError = new Error('E11000 duplicate key error: chain_index');
        duplicateError.code = 11000;
        throw duplicateError;
      }

      const document = { ...entry };
      documents.push(document);
      created.push(document);
    }
    return created;
  };
}

function restoreAuditLogModel() {
  AuditLog.findOne = originalFindOne;
  AuditLog.find = originalFind;
  AuditLog.create = originalCreate;
}

test('parallel appends retry duplicate indexes and persist a gapless chain', async t => {
  installInMemoryAuditLog();
  t.after(restoreAuditLogModel);

  const actorId = new mongoose.Types.ObjectId();
  const results = await Promise.all(Array.from({ length: 10 }, (_, index) =>
    appendAuditLog({
      eventType: 'PARALLEL_TEST',
      payload: { index },
      actorId,
      workspaceRef: 'workspace-1'
    })
  ));

  assert.equal(results.length, 10);
  assert.deepEqual(
    documents.map(document => document.chain_index).sort((left, right) => left - right),
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
  );
  assert.equal(new Set(documents.map(document => document.chain_index)).size, 10);
});

test('canonical payloads with different key order produce the same payload hash', async t => {
  installInMemoryAuditLog();
  t.after(restoreAuditLogModel);

  const actorId = new mongoose.Types.ObjectId();
  await appendAuditLog({
    eventType: 'CANONICAL_TEST',
    payload: { a: 1, b: 2 },
    actorId,
    workspaceRef: 'workspace-1'
  });
  await appendAuditLog({
    eventType: 'CANONICAL_TEST',
    payload: { b: 2, a: 1 },
    actorId,
    workspaceRef: 'workspace-1'
  });

  assert.equal(documents[0].payload_hash, documents[1].payload_hash);
  const expectedSignature = crypto.createHash('sha256')
    .update(
      `${documents[0].previous_hash}|{"a":1,"b":2}|${documents[0].timestamp}|${documents[0].event_type}`
    )
    .digest('hex');
  assert.equal(documents[0].signature_sha256, expectedSignature);
});

test('canonical serialization sorts nested object keys and preserves array order', async t => {
  installInMemoryAuditLog();
  t.after(restoreAuditLogModel);

  const actorId = new mongoose.Types.ObjectId();
  await appendAuditLog({
    eventType: 'NESTED_CANONICAL_TEST',
    payload: { nested: { z: 1, a: 2 }, items: [{ y: 1, x: 2 }, 3] },
    actorId,
    workspaceRef: 'workspace-1'
  });
  await appendAuditLog({
    eventType: 'NESTED_CANONICAL_TEST',
    payload: { items: [{ x: 2, y: 1 }, 3], nested: { a: 2, z: 1 } },
    actorId,
    workspaceRef: 'workspace-1'
  });

  assert.equal(documents[0].payload_hash, documents[1].payload_hash);
});

test('append retries at most three times for duplicate chain indexes', async t => {
  installInMemoryAuditLog();
  t.after(restoreAuditLogModel);
  let attempts = 0;
  AuditLog.create = async () => {
    attempts += 1;
    const duplicateError = new Error('E11000 duplicate key error: chain_index');
    duplicateError.code = 11000;
    throw duplicateError;
  };

  await assert.rejects(
    appendAuditLog({
      eventType: 'RETRY_EXHAUSTION_TEST',
      payload: {},
      actorId: new mongoose.Types.ObjectId(),
      workspaceRef: 'workspace-1'
    }),
    {
      code: 11000,
      message: 'AuditLog append failed after 3 attempts due to duplicate chain_index.'
    }
  );
  assert.equal(attempts, 3);
});

test('verifyChain validates stored hashes and reports the first broken record', async t => {
  installInMemoryAuditLog();
  t.after(restoreAuditLogModel);

  const actorId = new mongoose.Types.ObjectId();
  await appendAuditLog({
    eventType: 'VERIFY_TEST',
    payload: { index: 0 },
    actorId,
    workspaceRef: 'workspace-1'
  });
  await appendAuditLog({
    eventType: 'VERIFY_TEST',
    payload: { index: 1 },
    actorId,
    workspaceRef: 'workspace-1'
  });

  assert.deepEqual(await verifyChain({ fromIndex: 0, toIndex: 1 }), {
    valid: true,
    broken_at: null,
    total_checked: 2
  });

  documents[1].payload.index = 9;
  assert.deepEqual(await verifyChain({ fromIndex: 0, toIndex: 1 }), {
    valid: false,
    broken_at: 1,
    total_checked: 1
  });
});
