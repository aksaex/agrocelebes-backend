const path = require('node:path');

if (!process.argv.includes('--yes')) {
  console.error('Refusing to wipe AuditLog without the --yes flag.');
  process.exit(1);
}

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const AuditLog = require('../models/AuditLog');

(async () => {
  if (!process.env.MONGO_URI) {
    throw new Error('MONGO_URI is not configured.');
  }

  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 10000 });
  const result = await AuditLog.deleteMany({});
  console.log(
    `AuditLog lama di-wipe, ${result.deletedCount} record dihapus, chain dimulai dari GENESIS.`
  );
})().catch(error => {
  const uriPattern = /mongodb(?:\+srv)?:\/\/[^\s"'`]+/g;
  console.error(error.name + ': ' + String(error.message || error).replace(uriPattern, '[URI REDACTED]'));
  process.exitCode = 1;
}).finally(async () => {
  await mongoose.disconnect().catch(() => {});
});
