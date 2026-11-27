const mongoose = require('mongoose');

async function nextForwardContractNumber() {
  const period = new Date().toISOString().slice(0, 7).replace('-', '');
  const counters = mongoose.connection.db.collection('forwardcontractcounters');
  const counter = await counters.findOneAndUpdate(
    { _id: period },
    { $inc: { sequence: 1 } },
    { upsert: true, returnDocument: 'after' }
  );
  const document = counter && counter.value ? counter.value : counter;
  if (!document || !Number.isInteger(document.sequence)) {
    throw new Error('Failed to allocate a forward contract sequence number.');
  }
  const sequence = document.sequence;

  return `FC-${period}-${String(sequence).padStart(4, '0')}`;
}

module.exports = { nextForwardContractNumber };
