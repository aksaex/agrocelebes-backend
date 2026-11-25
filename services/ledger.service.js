const crypto = require('node:crypto');
const mongoose = require('mongoose');
const AuditLog = require('../models/AuditLog');

const MAX_APPEND_ATTEMPTS = 3;
const DUPLICATE_KEY_RETRY_DELAY_MS = 50;

let retryQueue = Promise.resolve();
let warnedStandalone = false;

function sortKeysDeep(value) {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }

  if (value === null || typeof value !== 'object') {
    return value;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return value;
  }

  return Object.keys(value).sort().reduce((sorted, key) => {
    sorted[key] = sortKeysDeep(value[key]);
    return sorted;
  }, Object.create(null));
}

function canonicalStringify(obj) {
  return JSON.stringify(sortKeysDeep(obj));
}

function computeHash(prevHash, payloadCanonical, timestampIso, eventType) {
  const concatenated = `${prevHash}|${payloadCanonical}|${timestampIso}|${eventType}`;
  return crypto.createHash('sha256').update(concatenated).digest('hex');
}

function hashPayload(payloadCanonical) {
  return crypto.createHash('sha256').update(payloadCanonical).digest('hex');
}

function getTopologyType() {
  if (mongoose.connection.readyState !== 1) {
    return null;
  }

  const client = mongoose.connection.getClient();
  return client.topology && client.topology.description
    ? client.topology.description.type
    : null;
}

function supportsTransactions(topologyType) {
  return topologyType === 'ReplicaSetWithPrimary' || topologyType === 'Sharded';
}

function withRetryLock(operation) {
  const previous = retryQueue;
  let release;
  retryQueue = new Promise(resolve => {
    release = resolve;
  });

  return previous.then(async () => {
    try {
      return await operation();
    } finally {
      release();
    }
  });
}

function wait(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function isChainIndexDuplicate(error) {
  if (error.code !== 11000) {
    return false;
  }

  if (error.keyPattern) {
    return Object.prototype.hasOwnProperty.call(error.keyPattern, 'chain_index');
  }

  if (error.keyValue) {
    return Object.prototype.hasOwnProperty.call(error.keyValue, 'chain_index');
  }

  return typeof error.message === 'string' && error.message.includes('chain_index');
}

async function insertAuditLog({ eventType, payload, actorId, workspaceId }, session) {
  let lastQuery = AuditLog.findOne();
  lastQuery = lastQuery.sort({ chain_index: -1 });
  if (session) {
    lastQuery = lastQuery.session(session);
  }

  const lastDocument = await lastQuery.exec();
  const prevHash = lastDocument ? lastDocument.signature_sha256 : 'GENESIS';
  const nextIndex = lastDocument ? lastDocument.chain_index + 1 : 0;
  const timestampIso = new Date().toISOString();
  const payloadCanonical = canonicalStringify(payload);

  if (payloadCanonical === undefined) {
    throw new TypeError('AuditLog payload must be JSON-serializable.');
  }

  const signature = computeHash(prevHash, payloadCanonical, timestampIso, eventType);
  const [createdDocument] = await AuditLog.create([{
    previous_hash: prevHash,
    chain_index: nextIndex,
    signature_sha256: signature,
    payload_hash: hashPayload(payloadCanonical),
    event_type: eventType,
    timestamp: timestampIso,
    actor_id: actorId,
    workspace_id: workspaceId,
    payload
  }], session ? { session } : undefined);

  return createdDocument;
}

async function appendAttempt(input, useTransaction) {
  if (!useTransaction) {
    return insertAuditLog(input);
  }

  const session = await mongoose.connection.startSession();
  try {
    let createdDocument;
    await session.withTransaction(async () => {
      createdDocument = await insertAuditLog(input, session);
    });
    return createdDocument;
  } finally {
    await session.endSession();
  }
}

async function appendAuditLog({ eventType, payload, actorId, workspaceId, session }) {
  if (typeof eventType !== 'string' || eventType.length === 0) {
    throw new TypeError('AuditLog eventType must be a non-empty string.');
  }

  if (payload === undefined) {
    throw new TypeError('AuditLog payload is required.');
  }

  if (typeof workspaceId !== 'string' || workspaceId.trim() === '') {
    throw new TypeError('AuditLog workspaceId must be a non-empty string.');
  }

  const input = { eventType, payload, actorId, workspaceId };
  if (session) {
    return insertAuditLog(input, session);
  }

  const topologyType = getTopologyType();
  const useTransaction = supportsTransactions(topologyType);
  if (topologyType === 'Single' && !warnedStandalone) {
    console.warn(
      '[ledger] MongoDB standalone topology detected; appends use best-effort writes without transactions.'
    );
    warnedStandalone = true;
  }

  for (let attempt = 1; attempt <= MAX_APPEND_ATTEMPTS; attempt += 1) {
    try {
      const operation = () => appendAttempt(
        input,
        useTransaction
      );
      return attempt === 1 ? await operation() : await withRetryLock(operation);
    } catch (error) {
      if (!isChainIndexDuplicate(error)) {
        throw error;
      }

      if (attempt === MAX_APPEND_ATTEMPTS) {
        const retryError = new Error(
          `AuditLog append failed after ${MAX_APPEND_ATTEMPTS} attempts due to duplicate chain_index.`,
          { cause: error }
        );
        retryError.code = error.code;
        throw retryError;
      }

      await wait(DUPLICATE_KEY_RETRY_DELAY_MS);
    }
  }

  throw new Error('AuditLog append failed without a result.');
}

async function verifyChain({ fromIndex, toIndex } = {}) {
  const range = {};
  if (fromIndex !== undefined || toIndex !== undefined) {
    range.chain_index = {};
    if (fromIndex !== undefined) {
      range.chain_index.$gte = fromIndex;
    }
    if (toIndex !== undefined) {
      range.chain_index.$lte = toIndex;
    }
  }

  const query = AuditLog.find(range).sort({ chain_index: 1 });
  const documents = await query.exec();
  if (documents.length === 0) {
    return { valid: true, total_checked: 0, broken_at: null };
  }

  let previousDocument = null;
  const firstIndex = documents[0].chain_index;
  if (firstIndex > 0) {
    previousDocument = await AuditLog.findOne({ chain_index: firstIndex - 1 }).exec();
  }

  for (let index = 0; index < documents.length; index += 1) {
    const document = documents[index];
    const expectedPreviousHash = previousDocument
      ? previousDocument.signature_sha256
      : 'GENESIS';
    const expectedHash = computeHash(
      expectedPreviousHash,
      canonicalStringify(document.payload),
      document.timestamp,
      document.event_type
    );

    if (
      document.signature_sha256 !== expectedHash ||
      document.previous_hash !== expectedPreviousHash
    ) {
      return {
        valid: false,
        broken_at: document.chain_index,
        total_checked: index
      };
    }

    previousDocument = document;
  }

  return {
    valid: true,
    broken_at: null,
    total_checked: documents.length
  };
}

module.exports = {
  appendAuditLog,
  verifyChain
};
