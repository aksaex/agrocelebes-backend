const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeRole, isValidRole, VALID_ROLES } = require('../utils/roles');
const User = require('../models/User');

test('[Roles] Menormalkan role pembeli menjadi kud', () => {
  assert.strictEqual(normalizeRole('pembeli'), 'kud');
});

test('[Roles] Menormalkan role kopdes menjadi kud', () => {
  assert.strictEqual(normalizeRole('kopdes'), 'kud');
});

test('[Roles] Menormalkan semua peran legacy menjadi kud', () => {
  for (const role of ['pembeli', 'kopdes', 'kios', 'logistik']) {
    assert.strictEqual(normalizeRole(role), 'kud');
  }
});

test('[Roles] Menormalkan role dengan spasi dan kapital', () => {
  assert.strictEqual(normalizeRole('  PaBrIk  '), 'pabrik');
});

test('[Roles] Role valid untuk petani', () => {
  assert.strictEqual(isValidRole('petani'), true);
});

test('[Roles] Role tidak valid ditolak', () => {
  assert.strictEqual(isValidRole('superadmin'), false);
});

test('[Roles] Daftar role valid memuat seluruh role inti', () => {
  assert.deepStrictEqual(VALID_ROLES, ['petani', 'kud', 'pabrik', 'admin']);
  assert.deepStrictEqual(User.schema.path('role').enumValues, VALID_ROLES);
});

test('[Roles] User lama dengan role legacy lolos validasi setelah dinormalisasi', async () => {
  for (const role of ['kios', 'logistik', 'kopdes', 'pembeli']) {
    const user = new User({
      nama: 'Pengguna Legacy',
      email: `${role}@example.test`,
      password: 'secret',
      role,
      workspace_id: 'KOPDES_LAWALLU'
    });
    await user.validate();
    assert.equal(user.role, 'kud');
  }
});