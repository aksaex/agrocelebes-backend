const path = require('node:path');

if (!process.argv.includes('--yes')) {
  console.error('Refusing to wipe business collections without the --yes flag.');
  process.exit(1);
}

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');

const COLLECTIONS = [
  'users',
  'escrows',
  'lelangs',
  'jurnals',
  'chats',
  'bandingkuds',
  'auditlogs'
];

(async () => {
  if (!process.env.MONGO_URI) {
    throw new Error('MONGO_URI is not configured.');
  }

  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 10000 });

  for (const collectionName of COLLECTIONS) {
    const collection = mongoose.connection.db.collection(collectionName);
    const result = await collection.deleteMany({});
    console.log(`${collectionName}: ${result.deletedCount} record dihapus.`);
  }
})().catch(error => {
  const uriPattern = /mongodb(?:\+srv)?:\/\/[^\s"'`]+/g;
  console.error(error.name + ': ' + String(error.message || error).replace(uriPattern, '[URI REDACTED]'));
  process.exitCode = 1;
}).finally(async () => {
  await mongoose.disconnect().catch(() => {});
});
