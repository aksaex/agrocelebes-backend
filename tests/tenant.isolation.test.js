require('dotenv').config();
process.env.JWT_SECRET = process.env.JWT_SECRET || 'tenant-isolation-test-only';

const { after, before, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');
const Escrow = require('../models/Escrow');
const escrowRouter = require('../routes/escrow');
const authRouter = require('../routes/auth');
const runMongoIntegration = Boolean(process.env.MONGO_URI) && process.env.SKIP_MONGO_INTEGRATION !== 'true';

describe('Workspace tenant isolation integration', { skip: !runMongoIntegration }, () => {
  const workspaceA = 'KOPDES_LAWALLU';
  const workspaceB = 'KOPDES_TEST_B';
  let server;
  let baseUrl;
  let userA;
  let userB;
  let admin;
  let escrowA;
  let escrowB;
  let testEmails = [];
  let registeredEmail;
  const testPassword = 'TestPass123!';

  const tokenFor = user => jwt.sign({
    id: String(user._id),
    role: user.role,
    workspace_id: user.workspace_id
  }, process.env.JWT_SECRET, { expiresIn: '1h' });

  const authHeader = user => `Bearer ${tokenFor(user)}`;

  before(async () => {
    await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 10000 });

    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    testEmails = [
      `kud-a-${suffix}@integration.test`,
      `kud-b-${suffix}@integration.test`,
      `admin-${suffix}@integration.test`
    ];
    registeredEmail = `tenant-register-${suffix}@gmail.com`;
    const passwordHash = await bcrypt.hash(testPassword, 4);
    [userA, userB, admin] = await User.create([
      {
        nama: 'KUD Workspace A',
        email: testEmails[0],
        password: passwordHash,
        role: 'kud',
        no_hp: `test-${suffix}-a`,
        workspace_id: workspaceA
      },
      {
        nama: 'KUD Workspace B',
        email: testEmails[1],
        password: passwordHash,
        role: 'kud',
        no_hp: `test-${suffix}-b`,
        workspace_id: workspaceB
      },
      {
        nama: 'Tenant Admin',
        email: testEmails[2],
        password: passwordHash,
        role: 'admin',
        no_hp: `test-${suffix}-admin`,
        workspace_id: null
      }
    ]);

    [escrowA, escrowB] = await Escrow.create([
      {
        workspace_id: workspaceA,
        petani_id: new mongoose.Types.ObjectId(),
        kud_id: userA._id,
        komoditas: 'Tenant isolation A',
        tonase: 1,
        nilai_kontrak: 1000,
        status: 'pending'
      },
      {
        workspace_id: workspaceB,
        petani_id: new mongoose.Types.ObjectId(),
        kud_id: userB._id,
        komoditas: 'Tenant isolation B',
        tonase: 1,
        nilai_kontrak: 1000,
        status: 'pending'
      }
    ]);

    const app = express();
    app.use(express.json());
    app.use('/api/auth', authRouter);
    app.use('/api/escrow', escrowRouter);
    server = await new Promise((resolve, reject) => {
      const listeningServer = app.listen(0, '127.0.0.1', () => resolve(listeningServer));
      listeningServer.once('error', reject);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    try {
      if (mongoose.connection.readyState === 1) {
        await Escrow.deleteMany({ _id: { $in: [escrowA?._id, escrowB?._id].filter(Boolean) } });
        await User.deleteMany({ _id: { $in: [userA?._id, userB?._id, admin?._id].filter(Boolean) } });
        await User.deleteMany({
          email: { $regex: '^(kud-a|kud-b|admin)-.*@integration\\.test$' }
        });
        if (registeredEmail) {
          await User.deleteOne({ email: registeredEmail });
        }
      }
    } finally {
      if (server && server.listening) {
        await new Promise(resolve => server.close(resolve));
      }
      await mongoose.disconnect();
    }
  });

  it('lists only escrow documents in the authenticated user workspace', async () => {
    const response = await fetch(`${baseUrl}/api/escrow`, {
      headers: { Authorization: authHeader(userA) }
    });

    assert.equal(response.status, 200);
    const records = await response.json();
    assert.ok(records.some(record => record._id === String(escrowA._id)));
    assert.equal(records.some(record => record._id === String(escrowB._id)), false);
    assert.ok(records.every(record => record.workspace_id === workspaceA));
  });

  it('returns 404 when a user reads another workspace escrow by id', async () => {
    const response = await fetch(`${baseUrl}/api/escrow/${escrowB._id}`, {
      headers: { Authorization: authHeader(userA) }
    });

    assert.equal(response.status, 404);
  });

  it('returns 404 when a user updates another workspace escrow by id', async () => {
    const response = await fetch(`${baseUrl}/api/escrow/${escrowB._id}/verify-land`, {
      method: 'PUT',
      headers: { Authorization: authHeader(userA), 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });

    assert.equal(response.status, 404);
  });

  it('allows an admin to list escrow records across workspaces', async () => {
    const response = await fetch(`${baseUrl}/api/escrow`, {
      headers: { Authorization: authHeader(admin) }
    });

    assert.equal(response.status, 200);
    const records = await response.json();
    const visibleIds = records.map(record => record._id);
    assert.ok(visibleIds.includes(String(escrowA._id)));
    assert.ok(visibleIds.includes(String(escrowB._id)));
  });

  it('assigns the default workspace at registration and includes workspace claims in login JWTs', async () => {
    const registration = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nama: 'New Tenant Farmer',
        email: registeredEmail,
        password: testPassword,
        role: 'petani',
        no_hp: `register-${Date.now()}`
      })
    });

    assert.equal(registration.status, 201);
    const registeredUser = await User.findOne({ email: registeredEmail });
    assert.equal(registeredUser.workspace_id, workspaceA);

    const login = async user => fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email, password: testPassword })
    });

    for (const [user, expectedWorkspace] of [[userA, workspaceA], [admin, null]]) {
      const response = await login(user);
      assert.equal(response.status, 200);
      const cookie = response.headers.get('set-cookie');
      const token = cookie && cookie.match(/(?:^|;\s*)token=([^;]+)/)?.[1];
      assert.ok(token);
      assert.equal(jwt.verify(token, process.env.JWT_SECRET).workspace_id, expectedWorkspace);
    }
  });
});
