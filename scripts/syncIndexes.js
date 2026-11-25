const path = require('node:path');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const AuditLog = require('../models/AuditLog');

(async () => {
  if (!process.env.MONGO_URI) {
    throw new Error('MONGO_URI is not configured.');
  }

  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 10000 });
  const droppedIndexes = await AuditLog.syncIndexes();
  const indexes = await mongoose.connection.db.collection('auditlogs').listIndexes().toArray();
  const chainIndex = indexes.find(index => index.name === 'chain_index_1');
  const eventIndex = indexes.find(index => index.name === 'event_type_1_createdAt_-1');

  for (const index of indexes) {
    console.log(JSON.stringify({
      name: index.name,
      key: index.key,
      unique: index.unique === true
    }));
  }

  if (!chainIndex || chainIndex.unique !== true || !eventIndex) {
    throw new Error('Expected AuditLog indexes were not found or chain_index is not unique.');
  }

  console.log(`AuditLog indexes synchronized; dropped indexes: ${JSON.stringify(droppedIndexes)}.`);
})().catch(error => {
  const uriPattern = /mongodb(?:\+srv)?:\/\/[^\s"'`]+/g;
  console.error(error.name + ': ' + String(error.message || error).replace(uriPattern, '[URI REDACTED]'));
  process.exitCode = 1;
}).finally(async () => {
  await mongoose.disconnect().catch(() => {});
});
