require('dotenv').config();
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const User = require('../models/User');   // <- ../ bukan ./

(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const hash = await bcrypt.hash('AgroCelebes2026!', 10);
  const r = await User.updateMany({}, { $set: { password: hash } });
  console.log('Reset', r.modifiedCount, 'users -> password: AgroCelebes2026!');
  
  const test = await User.findOne({ email: 'petani.demo@agrocelebes.local' }).select('+password');
  const ok = await bcrypt.compare('AgroCelebes2026!', test.password);
  console.log('Verify petani.demo:', ok ? 'OK' : 'FAILED');
  
  await mongoose.disconnect();
})();
