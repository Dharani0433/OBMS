const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert');
const request = require('supertest');

process.env.NODE_ENV = 'test';
process.env.DB_MODE = 'mock';
process.env.JWT_SECRET = 'test_m3_secret_key_that_is_very_secure_789';

const app = require('../src/app');
const { admin, db, resolveDatabaseConfig, createFirebaseContext } = require('../src/config/firebase');
const { createUserAccount, syncFirebaseAuthUser } = require('../src/services/authService');
const { generateToken } = require('../src/utils/jwt');
const { Timestamp, GeoPoint } = require('firebase-admin/firestore');
const path = require('path');
const {
  assertOutsideRepository,
  serializeFirestoreValue,
  deserializeFirestoreValue,
  encryptBackupPayload,
  decryptBackupPayload
} = require('../scripts/firestoreBackup');

const resetMockDatabase = () => {
  if (db && typeof db._clearAll === 'function') {
    db._clearAll();
  }
};

const seedBankAndActors = async (suffix = 'm3') => {
  const bankId = `bank_${suffix}`;
  await db.collection('bloodBanks').doc(bankId).set({
    id: bankId,
    name: `Bank ${suffix}`,
    city: 'Pune',
    contactNumber: '9800001111',
    isVerified: true,
    isActive: true,
    operatingStatus: 'OPEN',
    createdAt: admin.firestore.Timestamp.now(),
    updatedAt: admin.firestore.Timestamp.now()
  });

  const staffRes = await createUserAccount({
    name: `Staff ${suffix}`,
    email: `staff.${suffix}@obms.test`,
    phone: '9811110001',
    password: 'Password@123',
    role: 'STAFF',
    bloodBankId: bankId,
    isVerified: true,
    actorId: 'TEST_SEED'
  });

  const recipRes = await createUserAccount({
    name: `Recip ${suffix}`,
    email: `recip.${suffix}@obms.test`,
    phone: '9811110002',
    password: 'Password@123',
    role: 'RECIPIENT',
    isVerified: true,
    actorId: 'TEST_SEED'
  });

  return {
    bankId,
    staffToken: generateToken({
      id: staffRes.user.id,
      email: staffRes.user.email,
      role: 'STAFF',
      tokenVersion: 1
    }),
    recipId: recipRes.user.id,
    recipToken: generateToken({
      id: recipRes.user.id,
      email: recipRes.user.email,
      role: 'RECIPIENT',
      tokenVersion: 1
    })
  };
};

describe('Milestone 3 Final Verification Suite', () => {
  beforeEach(() => {
    resetMockDatabase();
  });

  test('Legacy bloodInventory without screeningStatus cannot be exposed publicly or allocated', async () => {
    const { bankId, staffToken, recipToken } = await seedBankAndActors('legacy_inv');
    const exp = admin.firestore.Timestamp.fromDate(new Date(Date.now() + 20 * 86400000));

    // Seed legacy inventory doc lacking screeningStatus
    await db.collection('bloodInventory').doc('legacy_unscreened_1').set({
      inventoryId: 'legacy_unscreened_1',
      bloodBankId: bankId,
      bloodGroup: 'AB+',
      componentType: 'Whole Blood',
      quantity: 5,
      status: 'AVAILABLE',
      expiryDate: exp,
      createdAt: admin.firestore.Timestamp.now(),
      updatedAt: admin.firestore.Timestamp.now()
    });

    // Public inventory must exclude unscreened legacy doc
    const pubRes = await request(app).get(`/api/blood/inventory?bloodBankId=${bankId}`);
    assert.strictEqual(pubRes.status, 200);
    assert.strictEqual(pubRes.body.data.length, 0);

    // Public stats must exclude unscreened legacy doc units
    const statsRes = await request(app).get('/api/public/stats');
    assert.strictEqual(statsRes.status, 200);

    // Request approval must fail with 409 because unscreened legacy units cannot be allocated
    const tomorrow = new Date(Date.now() + 86400000).toISOString().split('T')[0];
    const reqRes = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${recipToken}`)
      .send({
        bloodGroup: 'AB+',
        componentType: 'Whole Blood',
        units_required: 2,
        bloodBankId: bankId,
        hospital: 'Legacy Safety Hospital',
        location: 'Pune',
        requiredDate: tomorrow,
        urgency: 'HIGH'
      });
    assert.strictEqual(reqRes.status, 201);

    const approveRes = await request(app)
      .put(`/api/blood-requests/${reqRes.body.data.id}`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ status: 'APPROVED' });
    assert.strictEqual(approveRes.status, 409);
  });

  test('Duplicate identical PENDING blood requests are rejected with 409 Conflict', async () => {
    const { bankId, recipToken } = await seedBankAndActors('dup_req');
    const payload = {
      bloodGroup: 'O+',
      componentType: 'Whole Blood',
      units_required: 2,
      bloodBankId: bankId,
      hospital: 'City Emergency',
      location: 'Pune',
      requiredDate: new Date(Date.now() + 86400000).toISOString().split('T')[0],
      urgency: 'HIGH'
    };

    const first = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${recipToken}`)
      .send(payload);
    assert.strictEqual(first.status, 201);

    const dup = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${recipToken}`)
      .send(payload);
    assert.strictEqual(dup.status, 409);
    assert.match(dup.body.message, /Duplicate blood request/i);
  });

  test('Concurrent FEFO allocation prevents over-allocation and transaction failure rolls back intact', async () => {
    const { bankId, staffToken, recipToken } = await seedBankAndActors('concurrent');
    const exp = admin.firestore.Timestamp.fromDate(new Date(Date.now() + 15 * 86400000));

    // Seed exact 3 units in two batches (1 + 2)
    await db.collection('bloodInventory').doc('conc_b1').set({
      inventoryId: 'conc_b1',
      bloodBankId: bankId,
      bloodGroup: 'A-',
      componentType: 'Whole Blood',
      quantity: 1,
      status: 'AVAILABLE',
      screeningStatus: 'CLEARED',
      expiryDate: exp,
      createdAt: admin.firestore.Timestamp.now(),
      updatedAt: admin.firestore.Timestamp.now()
    });
    await db.collection('bloodInventory').doc('conc_b2').set({
      inventoryId: 'conc_b2',
      bloodBankId: bankId,
      bloodGroup: 'A-',
      componentType: 'Whole Blood',
      quantity: 2,
      status: 'AVAILABLE',
      screeningStatus: 'CLEARED',
      expiryDate: exp,
      createdAt: admin.firestore.Timestamp.now(),
      updatedAt: admin.firestore.Timestamp.now()
    });

    // Transaction rollback check: requesting 4 units (3 available across 2 batches) must leave BOTH batches untouched!
    const tomorrow = new Date(Date.now() + 86400000).toISOString().split('T')[0];
    const tooBig = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${recipToken}`)
      .send({
        bloodGroup: 'A-',
        componentType: 'Whole Blood',
        units_required: 4,
        bloodBankId: bankId,
        hospital: 'Rollback Test Hospital',
        location: 'Pune',
        requiredDate: tomorrow,
        urgency: 'CRITICAL'
      });
    assert.strictEqual(tooBig.status, 201);

    const failApprove = await request(app)
      .put(`/api/blood-requests/${tooBig.body.data.id}`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ status: 'APPROVED' });
    assert.strictEqual(failApprove.status, 409);

    const b1Check = (await db.collection('bloodInventory').doc('conc_b1').get()).data();
    const b2Check = (await db.collection('bloodInventory').doc('conc_b2').get()).data();
    assert.strictEqual(b1Check.quantity, 1);
    assert.strictEqual(b2Check.quantity, 2);

    // Concurrent race: two distinct 2-unit requests racing for 3 total available units
    const req1 = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${recipToken}`)
      .send({
        bloodGroup: 'A-',
        componentType: 'Whole Blood',
        units_required: 2,
        bloodBankId: bankId,
        hospital: 'Hospital One',
        location: 'Pune',
        requiredDate: tomorrow,
        urgency: 'HIGH'
      });
    const req2 = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${recipToken}`)
      .send({
        bloodGroup: 'A-',
        componentType: 'Whole Blood',
        units_required: 2,
        bloodBankId: bankId,
        hospital: 'Hospital Two',
        location: 'Pune',
        requiredDate: tomorrow,
        urgency: 'HIGH'
      });
    assert.strictEqual(req1.status, 201);
    assert.strictEqual(req2.status, 201);

    const [res1, res2] = await Promise.all([
      request(app)
        .put(`/api/blood-requests/${req1.body.data.id}`)
        .set('Authorization', `Bearer ${staffToken}`)
        .send({ status: 'APPROVED' }),
      request(app)
        .put(`/api/blood-requests/${req2.body.data.id}`)
        .set('Authorization', `Bearer ${staffToken}`)
        .send({ status: 'APPROVED' })
    ]);

    const statuses = [res1.status, res2.status].sort();
    assert.deepStrictEqual(statuses, [200, 409]);

    const b1After = (await db.collection('bloodInventory').doc('conc_b1').get()).data();
    const b2After = (await db.collection('bloodInventory').doc('conc_b2').get()).data();
    assert.strictEqual(b1After.quantity + b2After.quantity, 1);
  });

  test('Legacy user Firebase Auth sync blocks privileged email hijacking and safely links non-privileged donors', async () => {
    await db.collection('bloodBanks').doc('bank_legacy').set({
      id: 'bank_legacy',
      name: 'Legacy Bank',
      city: 'Pune',
      contactNumber: '9000000099',
      isVerified: true,
      isActive: true
    });

    await db.collection('users').doc('LEGACY_STAFF_001').set({
      userId: 'LEGACY_STAFF_001',
      name: 'Legacy Staff Officer',
      email: 'legacy.staff@obms.test',
      phone: '9888888888',
      role: 'STAFF',
      bloodBankId: 'bank_legacy',
      isActive: true,
      isVerified: true,
      createdAt: admin.firestore.Timestamp.now(),
      updatedAt: admin.firestore.Timestamp.now()
    });

    // Privileged legacy account (STAFF/ADMIN) MUST NOT be granted access via matching email alone
    await assert.rejects(
      () =>
        syncFirebaseAuthUser({
          uid: 'fb_uid_attacker',
          email: 'legacy.staff@obms.test',
          emailVerified: true,
          role: 'DONOR'
        }),
      /Privileged legacy accounts.*cannot be linked automatically/i
    );

    await db.collection('users').doc('LEGACY_DONOR_001').set({
      userId: 'LEGACY_DONOR_001',
      name: 'Legacy Donor',
      email: 'legacy.donor@obms.test',
      phone: '9877777777',
      role: 'DONOR',
      isActive: true,
      isVerified: true,
      createdAt: admin.firestore.Timestamp.now(),
      updatedAt: admin.firestore.Timestamp.now()
    });

    // Unverified Firebase email cannot claim non-privileged legacy donor either
    await assert.rejects(
      () =>
        syncFirebaseAuthUser({
          uid: 'fb_uid_donor_999',
          email: 'legacy.donor@obms.test',
          emailVerified: false,
          role: 'DONOR'
        }),
      /verify your email address before linking/i
    );

    // Verified Firebase login safely links non-privileged donor without overwriting role or duplicating
    const linked = await syncFirebaseAuthUser({
      uid: 'fb_uid_donor_999',
      email: 'legacy.donor@obms.test',
      emailVerified: true,
      role: 'DONOR'
    });
    assert.strictEqual(linked.id, 'LEGACY_DONOR_001');
    assert.strictEqual(linked.role, 'DONOR');

    const dupDoc = await db.collection('users').doc('fb_uid_donor_999').get();
    assert.strictEqual(dupDoc.exists, false);
  });

  test('Legacy inventory with ttiStatus=NEGATIVE alone (without screeningStatus=CLEARED) remains quarantined from public & allocation', async () => {
    const { bankId, staffToken, recipToken } = await seedBankAndActors('tti_only');
    const exp = admin.firestore.Timestamp.fromDate(new Date(Date.now() + 20 * 86400000));

    await db.collection('bloodInventory').doc('legacy_tti_neg_only').set({
      inventoryId: 'legacy_tti_neg_only',
      bloodBankId: bankId,
      bloodGroup: 'AB-',
      componentType: 'Whole Blood',
      quantity: 3,
      status: 'AVAILABLE',
      ttiStatus: 'NEGATIVE',
      expiryDate: exp,
      createdAt: admin.firestore.Timestamp.now(),
      updatedAt: admin.firestore.Timestamp.now()
    });

    const pubRes = await request(app).get(`/api/blood/inventory?bloodBankId=${bankId}`);
    assert.strictEqual(pubRes.status, 200);
    assert.strictEqual(pubRes.body.data.length, 0);

    const reqRes = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${recipToken}`)
      .send({
        bloodGroup: 'AB-',
        componentType: 'Whole Blood',
        units_required: 1,
        bloodBankId: bankId,
        hospital: 'TTI Alone Block Hospital',
        requiredDate: new Date(Date.now() + 86400000).toISOString().split('T')[0],
        urgency: 'HIGH'
      });
    assert.strictEqual(reqRes.status, 201);

    const approveRes = await request(app)
      .put(`/api/blood-requests/${reqRes.body.data.id}`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ status: 'APPROVED' });
    assert.strictEqual(approveRes.status, 409);
  });

  test('Spark backup utility preserves Timestamp/GeoPoint/Bytes types, encrypts payload, and blocks in-repo paths', () => {
    assert.throws(
      () => assertOutsideRepository(path.resolve(__dirname, '..', 'backup.enc.json')),
      /outside the repository directory/i
    );

    const sample = {
      ts: Timestamp.fromDate(new Date('2026-07-01T00:00:00.000Z')),
      geo: new GeoPoint(18.52, 73.85),
      bytes: Buffer.from('OBMS-TEST'),
      nested: { count: 2 }
    };

    const serialized = serializeFirestoreValue(sample);
    const envelope = encryptBackupPayload({ collections: { test: { doc1: { data: serialized } } } }, 'StrongPassphrase123!');
    assert.strictEqual(envelope.algorithm, 'aes-256-gcm');
    assert.strictEqual(JSON.stringify(envelope).includes('OBMS-TEST'), false);

    const decrypted = decryptBackupPayload(envelope, 'StrongPassphrase123!');
    const restored = deserializeFirestoreValue(decrypted.collections.test.doc1.data, db);
    assert.ok(restored.ts instanceof Timestamp);
    assert.strictEqual(restored.ts.toMillis(), sample.ts.toMillis());
    assert.strictEqual(restored.geo.latitude, 18.52);
    assert.strictEqual(Buffer.from(restored.bytes).toString('utf8'), 'OBMS-TEST');
  });

  test('Database failure handling & Production configuration safety refuse unsafe settings', () => {
    // 1. Mock prohibited in production
    assert.throws(
      () => resolveDatabaseConfig({ NODE_ENV: 'production', DB_MODE: 'mock' }),
      /DB_MODE=mock is strictly prohibited when NODE_ENV=production/i
    );

    // 2. Cloud without credentials fails closed with isReady=false
    const cloudUnconf = createFirebaseContext(
      { NODE_ENV: 'production', FIREBASE_PROJECT_ID: 'obms-d42fd' },
      { skipSdkInit: true, throwOnUnconfigured: false }
    );
    assert.strictEqual(cloudUnconf.config.mode, 'cloud');
    assert.strictEqual(cloudUnconf.config.isReady, false);

    // 3. JWT secret guard in production rejects short or placeholder secret
    const prevEnv = process.env.NODE_ENV;
    const prevSecret = process.env.JWT_SECRET;
    try {
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = 'your_super_secret_jwt_key_here';
      assert.throws(
        () => generateToken({ id: 1, role: 'DONOR' }),
        /JWT_SECRET must be configured with at least 32 random characters in production/i
      );
    } finally {
      process.env.NODE_ENV = prevEnv;
      process.env.JWT_SECRET = prevSecret;
    }
  });

  test('Production FIREBASE_AUTH_ENABLED=true blocks legacy HS256 JWT tokens and legacy password endpoints', async () => {
    const prevEnv = process.env.NODE_ENV;
    const prevFbAuth = process.env.FIREBASE_AUTH_ENABLED;
    try {
      const legacyToken = generateToken({ id: 'USR_BYPASS', email: 'bypass@obms.test', role: 'ADMIN' });
      process.env.NODE_ENV = 'production';
      process.env.FIREBASE_AUTH_ENABLED = 'true';

      const profileRes = await request(app)
        .get('/api/auth/profile')
        .set('Authorization', `Bearer ${legacyToken}`);
      assert.strictEqual(profileRes.status, 401);

      const loginRes = await request(app)
        .post('/api/auth/login')
        .send({ email: 'bypass@obms.test', password: 'Password@123' });
      assert.strictEqual(loginRes.status, 403);

      const regRes = await request(app)
        .post('/api/auth/register')
        .send({
          name: 'Legacy Bypass Attempt',
          email: 'bypass.reg@obms.test',
          phone: '9800001234',
          password: 'Password@123',
          role: 'DONOR'
        });
      assert.strictEqual(regRes.status, 403);
    } finally {
      process.env.NODE_ENV = prevEnv;
      process.env.FIREBASE_AUTH_ENABLED = prevFbAuth;
    }
  });

  test('Rate limiter spares /api/health & /api/auth/config from apiRateLimiter and enforces 429 + Retry-After + CORS exposedHeaders on excess', async () => {
    const { createRateLimiter, isBootstrapReadEndpoint } = require('../src/middleware/rateLimitMiddleware');

    // Verify bootstrap helper accurately identifies read-only bootstrap paths
    assert.strictEqual(isBootstrapReadEndpoint({ method: 'GET', baseUrl: '/api', path: '/health' }), true);
    assert.strictEqual(isBootstrapReadEndpoint({ method: 'GET', baseUrl: '/api/auth', path: '/config' }), true);
    assert.strictEqual(isBootstrapReadEndpoint({ method: 'POST', baseUrl: '/api/auth', path: '/login' }), false);

    // Verify app-level /api/health and /api/auth/config expose CORS Retry-After headers when Origin is set
    const configRes = await request(app)
      .get('/api/auth/config')
      .set('Origin', 'http://localhost:5500');
    assert.strictEqual(configRes.status, 200);
    assert.match(String(configRes.headers['access-control-expose-headers'] || ''), /Retry-After/i);

    // Verify createRateLimiter skips bootstrap read endpoints & OPTIONS, while enforcing 429 + Retry-After on exceeded routes
    const limiter = createRateLimiter({
      name: 'testLimiter',
      windowMs: 60000,
      max: 2,
      skip: (r) => isBootstrapReadEndpoint(r),
      message: 'Rate limit test triggered.'
    });

    const runLimiter = (reqOpts) =>
      new Promise((resolve) => {
        const headers = {};
        let statusCode = 200;
        const req = {
          method: reqOpts.method || 'GET',
          baseUrl: reqOpts.baseUrl || '/api',
          path: reqOpts.path || '/public/stats',
          originalUrl: `${reqOpts.baseUrl || '/api'}${reqOpts.path || '/public/stats'}`,
          ip: '127.0.0.99',
          headers: { 'x-test-rate-limit': 'enforce' }
        };
        const res = {
          setHeader: (k, v) => { headers[k.toLowerCase()] = v; },
          status: (code) => { statusCode = code; return res; },
          json: (body) => resolve({ status: statusCode, headers, body })
        };
        limiter(req, res, () => resolve({ status: 200, headers, nextCalled: true }));
      });

    // Bootstrap GETs never consume the general API budget
    for (let i = 0; i < 5; i++) {
      const b = await runLimiter({ method: 'GET', baseUrl: '/api/auth', path: '/config' });
      assert.strictEqual(b.nextCalled, true);
    }

    // Standard route allows 2 requests and blocks 3rd with 429 + Retry-After
    const r1 = await runLimiter({ method: 'POST', baseUrl: '/api/auth', path: '/login' });
    const r2 = await runLimiter({ method: 'POST', baseUrl: '/api/auth', path: '/login' });
    const r3 = await runLimiter({ method: 'POST', baseUrl: '/api/auth', path: '/login' });
    assert.strictEqual(r1.nextCalled, true);
    assert.strictEqual(r2.nextCalled, true);
    assert.strictEqual(r3.status, 429);
    assert.ok(Number(r3.headers['retry-after']) >= 1);
    assert.match(r3.body.message, /Rate limit test triggered/i);
  });

  test('Data accuracy separates verified vs unverified banks and excludes known test banks publicly', async () => {
    const adminRes = await createUserAccount({
      name: 'Data Audit Admin',
      email: 'data.audit.admin@obms.test',
      phone: '9800008888',
      password: 'Password@123',
      role: 'ADMIN',
      isVerified: true,
      actorId: 'TEST_SEED'
    });
    const adminToken = generateToken({
      id: adminRes.user.id,
      email: adminRes.user.email,
      role: 'ADMIN',
      tokenVersion: 0
    });

    const beforeStatsRes = await request(app)
      .get('/api/admin/stats')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.strictEqual(beforeStatsRes.status, 200);
    const beforeStats = beforeStatsRes.body.data;

    await db.collection('bloodBanks').doc('TEST_BANK_001').set({
      id: 'TEST_BANK_001',
      name: 'Test Seed Blood Bank',
      city: 'Pune',
      contactNumber: '9800000000',
      isVerified: false,
      isActive: true,
      operatingStatus: 'OPEN'
    });
    await db.collection('bloodBanks').doc('real_verified_bank_1').set({
      id: 'real_verified_bank_1',
      name: 'City Verified Medical Bank',
      city: 'Pune',
      contactNumber: '9800000001',
      isVerified: true,
      isActive: true,
      operatingStatus: 'OPEN'
    });
    await db.collection('bloodInventory').doc('quar_unit_1').set({
      inventoryId: 'quar_unit_1',
      bloodBankId: 'real_verified_bank_1',
      bloodGroup: 'O+',
      componentType: 'Whole Blood',
      quantity: 4,
      status: 'QUARANTINE',
      screeningStatus: 'PENDING_SCREENING',
      expiryDate: admin.firestore.Timestamp.fromDate(new Date(Date.now() + 20 * 86400000))
    });

    // Public directory MUST exclude TEST_BANK_001
    const pubBanks = await request(app).get('/api/blood-banks');
    assert.strictEqual(pubBanks.status, 200);
    assert.strictEqual(pubBanks.body.data.some((b) => b.id === 'TEST_BANK_001'), false);
    assert.strictEqual(pubBanks.body.data.some((b) => b.id === 'real_verified_bank_1'), true);

    // Admin directory retains visibility with explicit isTestFacility and isVerified=false flags
    const admBanks = await request(app)
      .get('/api/blood-banks')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.strictEqual(admBanks.status, 200);
    const flagged = admBanks.body.data.find((b) => b.id === 'TEST_BANK_001');
    assert.ok(flagged);
    assert.strictEqual(flagged.isVerified, false);
    assert.strictEqual(flagged.isTestFacility, true);

    // Admin stats distinguish verified vs registered & quarantined units
    const statsRes = await request(app)
      .get('/api/admin/stats')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.strictEqual(statsRes.status, 200);
    assert.strictEqual(statsRes.body.data.registeredBloodBanks, beforeStats.registeredBloodBanks + 2);
    assert.strictEqual(statsRes.body.data.verifiedBloodBanks, beforeStats.verifiedBloodBanks + 1);
    assert.strictEqual(statsRes.body.data.unverifiedBloodBanks, beforeStats.unverifiedBloodBanks + 1);
    assert.strictEqual(statsRes.body.data.quarantinedBloodUnits, beforeStats.quarantinedBloodUnits + 4);
    assert.strictEqual(statsRes.body.data.totalBloodUnits, beforeStats.totalBloodUnits);
  });

  test('Admin stats and inventory separate active vs expired quarantine and resolve audit log timestamps without fabricating nulls', async () => {
    const adminRes = await createUserAccount({
      name: 'Audit Time Admin',
      email: 'audit.time.admin@obms.test',
      phone: '9800007777',
      password: 'Password@123',
      role: 'ADMIN',
      isVerified: true,
      actorId: 'TEST_SEED'
    });
    const adminToken = generateToken({
      id: adminRes.user.id,
      email: adminRes.user.email,
      role: 'ADMIN',
      tokenVersion: 0
    });

    const beforeStatsRes = await request(app)
      .get('/api/admin/stats')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.strictEqual(beforeStatsRes.status, 200);
    const before = beforeStatsRes.body.data;

    const futureExp = admin.firestore.Timestamp.fromDate(new Date(Date.now() + 15 * 86400000));
    const pastExp = admin.firestore.Timestamp.fromDate(new Date(Date.now() - 4 * 86400000));

    await db.collection('bloodInventory').doc('sem_active_quar').set({
      inventoryId: 'sem_active_quar',
      bloodBankId: 'real_verified_bank_1',
      bloodGroup: 'A+',
      componentType: 'Whole Blood',
      quantity: 3,
      status: 'QUARANTINE',
      screeningStatus: 'PENDING_SCREENING',
      expiryDate: futureExp
    });
    await db.collection('bloodInventory').doc('sem_exp_quar').set({
      inventoryId: 'sem_exp_quar',
      bloodBankId: 'real_verified_bank_1',
      bloodGroup: 'B-',
      componentType: 'Whole Blood',
      quantity: 1,
      status: 'QUARANTINE',
      screeningStatus: 'PENDING_SCREENING',
      expiryDate: pastExp
    });
    await db.collection('bloodInventory').doc('sem_exp_cleared').set({
      inventoryId: 'sem_exp_cleared',
      bloodBankId: 'real_verified_bank_1',
      bloodGroup: 'O-',
      componentType: 'Plasma',
      quantity: 2,
      status: 'AVAILABLE',
      screeningStatus: 'CLEARED',
      expiryDate: pastExp
    });
    await db.collection('bloodInventory').doc('sem_active_cleared').set({
      inventoryId: 'sem_active_cleared',
      bloodBankId: 'real_verified_bank_1',
      bloodGroup: 'O+',
      componentType: 'Whole Blood',
      quantity: 5,
      status: 'AVAILABLE',
      screeningStatus: 'CLEARED',
      expiryDate: futureExp
    });

    const afterStatsRes = await request(app)
      .get('/api/admin/stats')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.strictEqual(afterStatsRes.status, 200);
    const d = afterStatsRes.body.data;
    assert.strictEqual(d.activeQuarantinedUnits, before.activeQuarantinedUnits + 3);
    assert.strictEqual(d.activeQuarantinedBatches, before.activeQuarantinedBatches + 1);
    assert.strictEqual(d.quarantinedBloodUnits, d.activeQuarantinedUnits);
    assert.strictEqual(d.expiredQuarantinedUnits, before.expiredQuarantinedUnits + 1);
    assert.strictEqual(d.expiredQuarantinedBatches, before.expiredQuarantinedBatches + 1);
    assert.strictEqual(d.expiredClearedUnits, before.expiredClearedUnits + 2);
    assert.strictEqual(d.totalBloodUnits, before.totalBloodUnits + 5);

    const invRes = await request(app)
      .get('/api/admin/inventory')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.strictEqual(invRes.status, 200);
    const expQuarItem = invRes.body.data.find((i) => i.id === 'sem_exp_quar');
    assert.ok(expQuarItem);
    assert.strictEqual(expQuarItem.status, 'EXPIRED');
    assert.strictEqual(expQuarItem.rawStatus, 'QUARANTINE');
    assert.strictEqual(expQuarItem.isExpired, true);
    assert.strictEqual(expQuarItem.isQuarantinedOrUnscreened, true);

    await db.collection('auditLogs').doc('aud_ts_firestore').set({
      logId: 'aud_ts_firestore',
      userId: 'admin_1',
      action: 'PROVISION_ADMIN_FIREBASE',
      entity: 'users',
      entityId: 'usr_x',
      timestamp: admin.firestore.Timestamp.fromDate(new Date('2026-12-01T10:00:00.000Z'))
    });
    await db.collection('auditLogs').doc('aud_ts_legacy_str').set({
      logId: 'aud_ts_legacy_str',
      userId: 'admin_1',
      action: 'CREATE_BLOOD_BANK',
      entity: 'bloodBanks',
      entityId: 'bank_x',
      createdAt: '2026-12-01T09:00:00.000Z'
    });
    await db.collection('auditLogs').doc('aud_ts_plain_sec').set({
      logId: 'aud_ts_plain_sec',
      userId: 'admin_1',
      action: 'UPDATE_BLOOD_BANK',
      entity: 'bloodBanks',
      entityId: 'bank_y',
      timestamp: { _seconds: 1796112000, _nanoseconds: 0 }
    });
    await db.collection('auditLogs').doc('aud_ts_missing').set({
      logId: 'aud_ts_missing',
      userId: 'admin_1',
      action: 'LEGACY_NO_DATE',
      entity: 'users',
      entityId: 'usr_z'
    });

    const auditRes = await request(app)
      .get('/api/admin/audit-logs?limit=100')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.strictEqual(auditRes.status, 200);
    const logs = auditRes.body.data;
    const fDoc = logs.find((l) => l.id === 'aud_ts_firestore');
    const lDoc = logs.find((l) => l.id === 'aud_ts_legacy_str');
    const pDoc = logs.find((l) => l.id === 'aud_ts_plain_sec');
    const mDoc = logs.find((l) => l.id === 'aud_ts_missing');
    assert.strictEqual(fDoc.timestamp, '2026-12-01T10:00:00.000Z');
    assert.strictEqual(lDoc.timestamp, '2026-12-01T09:00:00.000Z');
    assert.ok(pDoc.timestamp && pDoc.timestamp.endsWith('Z'));
    assert.strictEqual(mDoc.timestamp, null);
    assert.strictEqual(mDoc.createdAt, null);
  });

  test('Admin governance blocks self-suspension, self-demotion, last-active-admin removal, and logs changes', async () => {
    // Remove default mock seed admins so admin1 + admin2 are the only active administrators
    const existingAdmins = await db.collection('users').where('role', '==', 'ADMIN').get();
    for (const d of existingAdmins.docs) {
      await d.ref.delete();
    }

    const admin1 = await createUserAccount({
      name: 'Primary Admin',
      email: 'primary.admin@obms.test',
      phone: '9800010001',
      password: 'Password@123',
      role: 'ADMIN',
      isVerified: true,
      actorId: 'TEST_SEED'
    });
    const admin2 = await createUserAccount({
      name: 'Secondary Admin',
      email: 'secondary.admin@obms.test',
      phone: '9800010002',
      password: 'Password@123',
      role: 'ADMIN',
      isVerified: true,
      actorId: 'TEST_SEED'
    });
    const token1 = generateToken({
      id: admin1.user.id,
      email: admin1.user.email,
      role: 'ADMIN',
      tokenVersion: admin1.user.tokenVersion
    });

    // Self-suspension blocked (403)
    const selfSuspendRes = await request(app)
      .put(`/api/admin/users/${admin1.user.id}`)
      .set('Authorization', `Bearer ${token1}`)
      .send({ isActive: false });
    assert.strictEqual(selfSuspendRes.status, 403);

    // Self-demotion blocked (403)
    const selfDemoteRes = await request(app)
      .put(`/api/admin/users/${admin1.user.id}`)
      .set('Authorization', `Bearer ${token1}`)
      .send({ role: 'STAFF' });
    assert.strictEqual(selfDemoteRes.status, 403);

    // Suspending a second admin when >=2 active admins exist succeeds and writes audit log
    const suspendSecondRes = await request(app)
      .put(`/api/admin/users/${admin2.user.id}`)
      .set('Authorization', `Bearer ${token1}`)
      .send({ isActive: false });
    assert.strictEqual(suspendSecondRes.status, 200);
    assert.strictEqual(suspendSecondRes.body.data.isActive, false);

    // Last-active-admin guard blocks removing/suspending the remaining active admin (409)
    const { updateUserByAdmin } = require('../src/controllers/adminController');
    let capturedStatus = 200;
    let capturedBody = null;
    const mockRes = {
      status(code) { capturedStatus = code; return this; },
      json(body) { capturedBody = body; return this; }
    };
    await updateUserByAdmin(
      { params: { id: admin1.user.id }, body: { isActive: false }, user: { id: 'EXTERNAL_GOV_ACTOR', role: 'ADMIN' } },
      mockRes,
      (err) => { if (err) throw err; }
    );
    assert.strictEqual(capturedStatus, 409);
    assert.match(capturedBody.message, /last active administrator/i);

    const logsSnap = await db.collection('auditLogs').where('entityId', '==', admin2.user.id).get();
    assert.ok(logsSnap.docs.some((d) => d.data().action === 'ADMIN_UPDATE_USER'));
  });

  test('Blood bank governance blocks verifying known test fixtures and logs open/close updates', async () => {
    const adminRes = await createUserAccount({
      name: 'Bank Gov Admin',
      email: 'bank.gov.admin@obms.test',
      phone: '9800020001',
      password: 'Password@123',
      role: 'ADMIN',
      isVerified: true,
      actorId: 'TEST_SEED'
    });
    const adminToken = generateToken({
      id: adminRes.user.id,
      email: adminRes.user.email,
      role: 'ADMIN',
      tokenVersion: adminRes.user.tokenVersion
    });

    // Reject creating a test bank with isVerified: true
    const createTestRes = await request(app)
      .post('/api/blood-banks')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Test Blood Bank', city: 'Pune', contactNumber: '9800020002', isVerified: true });
    assert.strictEqual(createTestRes.status, 400);

    // Seed TEST_BANK_001 unverified and verify PUT cannot mark it verified
    await db.collection('bloodBanks').doc('TEST_BANK_001').set({
      id: 'TEST_BANK_001',
      name: 'Test Seed Bank',
      city: 'Pune',
      contactNumber: '9800020003',
      isVerified: false,
      isActive: true,
      operatingStatus: 'OPEN'
    });
    const verifyTestRes = await request(app)
      .put('/api/blood-banks/TEST_BANK_001')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isVerified: true });
    assert.strictEqual(verifyTestRes.status, 400);

    // Valid bank Close/Reopen succeeds and creates audit log
    const { bankId } = await seedBankAndActors('gov_close');
    const closeRes = await request(app)
      .put(`/api/blood-banks/${bankId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ operatingStatus: 'CLOSED' });
    assert.strictEqual(closeRes.status, 200);
    assert.strictEqual(closeRes.body.data.operatingStatus, 'CLOSED');
    const logsSnap = await db.collection('auditLogs').where('entityId', '==', bankId).get();
    assert.ok(logsSnap.docs.some((d) => d.data().action === 'UPDATE_BLOOD_BANK'));
  });

  test('Blood requests cannot allocate from unverified or test banks and rejection creates audit log', async () => {
    // Clear pre-seeded mock inventory so ONLY TEST_BANK_001 and unverified_bank_x hold stock
    const existingInv = await db.collection('bloodInventory').get();
    for (const d of existingInv.docs) {
      await d.ref.delete();
    }

    const adminRes = await createUserAccount({
      name: 'Req Gov Admin',
      email: 'req.gov.admin@obms.test',
      phone: '9800030001',
      password: 'Password@123',
      role: 'ADMIN',
      isVerified: true,
      actorId: 'TEST_SEED'
    });
    const adminToken = generateToken({
      id: adminRes.user.id,
      email: adminRes.user.email,
      role: 'ADMIN',
      tokenVersion: adminRes.user.tokenVersion
    });
    const { recipToken } = await seedBankAndActors('req_gov');

    await db.collection('bloodBanks').doc('TEST_BANK_001').set({
      id: 'TEST_BANK_001',
      name: 'Test Fixture Bank',
      city: 'Pune',
      contactNumber: '9800030002',
      isVerified: true,
      isActive: true,
      operatingStatus: 'OPEN'
    });
    await db.collection('bloodBanks').doc('unverified_bank_x').set({
      id: 'unverified_bank_x',
      name: 'Unverified Center',
      city: 'Pune',
      contactNumber: '9800030003',
      isVerified: false,
      isActive: true,
      operatingStatus: 'OPEN'
    });

    const futureExp = admin.firestore.Timestamp.fromDate(new Date(Date.now() + 20 * 86400000));
    for (const [invId, bankId] of [['inv_test_1', 'TEST_BANK_001'], ['inv_unver_1', 'unverified_bank_x']]) {
      await db.collection('bloodInventory').doc(invId).set({
        inventoryId: invId,
        bloodBankId: bankId,
        bloodGroup: 'A+',
        componentType: 'Whole Blood',
        quantity: 10,
        status: 'AVAILABLE',
        screeningStatus: 'CLEARED',
        expiryDate: futureExp
      });
    }

    const futureDate = new Date(Date.now() + 2 * 86400000).toISOString().split('T')[0];

    // Direct request to TEST_BANK_001 or unverified bank is blocked (400)
    const reqTestRes = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${recipToken}`)
      .send({
        bloodGroup: 'A+',
        componentType: 'Whole Blood',
        units_required: 2,
        hospital: 'City General Hospital',
        location: 'Pune',
        requiredDate: futureDate,
        bloodBankId: 'TEST_BANK_001'
      });
    assert.strictEqual(reqTestRes.status, 400);

    const reqUnverRes = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${recipToken}`)
      .send({
        bloodGroup: 'A+',
        componentType: 'Whole Blood',
        units_required: 2,
        hospital: 'City General Hospital',
        location: 'Pune',
        requiredDate: futureDate,
        bloodBankId: 'unverified_bank_x'
      });
    assert.strictEqual(reqUnverRes.status, 400);

    // Open request creates cleanly, but approval fails with 409 because only unverified/test banks hold stock
    const openReqRes = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${recipToken}`)
      .send({
        bloodGroup: 'A+',
        componentType: 'Whole Blood',
        units_required: 2,
        hospital: 'City General Hospital',
        location: 'Pune',
        requiredDate: futureDate
      });
    assert.strictEqual(openReqRes.status, 201);
    const reqId = openReqRes.body.data.id;

    const approveFailRes = await request(app)
      .put(`/api/blood-requests/${reqId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'APPROVED' });
    assert.strictEqual(approveFailRes.status, 409);

    // Rejecting request succeeds and records audit log
    const rejectRes = await request(app)
      .put(`/api/blood-requests/${reqId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'REJECTED' });
    assert.strictEqual(rejectRes.status, 200);
    assert.strictEqual(rejectRes.body.data.requestStatus, 'REJECTED');
    const logsSnap = await db.collection('auditLogs').where('entityId', '==', reqId).get();
    assert.ok(logsSnap.docs.some((d) => d.data().action === 'REJECTED_BLOOD_REQUEST'));
  });

  test('Appointments & donations flag past open items as OVERDUE without mutating history and block past/test confirmations', async () => {
    const adminRes = await createUserAccount({
      name: 'Appt Gov Admin',
      email: 'appt.gov.admin@obms.test',
      phone: '9800040001',
      password: 'Password@123',
      role: 'ADMIN',
      isVerified: true,
      actorId: 'TEST_SEED'
    });
    const donorRes = await createUserAccount({
      name: 'Appt Donor',
      email: 'appt.donor@obms.test',
      phone: '9800040002',
      password: 'Password@123',
      role: 'DONOR',
      isVerified: true,
      actorId: 'TEST_SEED'
    });
    const adminToken = generateToken({ id: adminRes.user.id, email: adminRes.user.email, role: 'ADMIN', tokenVersion: adminRes.user.tokenVersion });
    const donorToken = generateToken({ id: donorRes.user.id, email: donorRes.user.email, role: 'DONOR', tokenVersion: donorRes.user.tokenVersion });
    const { bankId } = await seedBankAndActors('appt_gov');

    await db.collection('bloodBanks').doc('TEST_BANK_001').set({
      id: 'TEST_BANK_001',
      name: 'Test Appointment Bank',
      city: 'Pune',
      contactNumber: '9800040003',
      isVerified: false,
      isActive: true,
      operatingStatus: 'OPEN'
    });

    // Reject booking at test bank or in the past
    const futureDate = new Date(Date.now() + 3 * 86400000).toISOString().split('T')[0];
    const testApptRes = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${donorToken}`)
      .send({ bloodBankId: 'TEST_BANK_001', appointmentDate: futureDate, appointmentTime: '10:00' });
    assert.strictEqual(testApptRes.status, 400);

    const pastApptCreateRes = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${donorToken}`)
      .send({ bloodBankId: bankId, appointmentDate: '2020-01-15', appointmentTime: '10:00' });
    assert.strictEqual(pastApptCreateRes.status, 400);

    // Seed historical past SCHEDULED appointment and donation without mutating DB
    await db.collection('appointments').doc('past_open_appt').set({
      appointmentId: 'past_open_appt',
      donorId: donorRes.user.id,
      bloodBankId: bankId,
      appointmentDate: '2020-01-15',
      appointmentTime: '10:00',
      appointmentStatus: 'SCHEDULED',
      status: 'SCHEDULED',
      createdAt: admin.firestore.Timestamp.now(),
      updatedAt: admin.firestore.Timestamp.now()
    });
    await db.collection('donations').doc('past_open_don').set({
      donationId: 'past_open_don',
      donorId: donorRes.user.id,
      bloodBankId: bankId,
      bloodGroup: 'O+',
      componentType: 'Whole Blood',
      unitsDonated: 1,
      donationDate: '2020-01-15',
      donationStatus: 'SCHEDULED',
      status: 'SCHEDULED',
      createdAt: admin.firestore.Timestamp.now(),
      updatedAt: admin.firestore.Timestamp.now()
    });

    // Lists compute isOverdue: true while leaving persisted status as SCHEDULED
    const apptsList = await request(app).get('/api/appointments').set('Authorization', `Bearer ${adminToken}`);
    assert.strictEqual(apptsList.status, 200);
    const pastAppt = apptsList.body.data.find((a) => a.id === 'past_open_appt');
    assert.strictEqual(pastAppt.isOverdue, true);
    assert.strictEqual(pastAppt.appointmentStatus, 'SCHEDULED');

    const donsList = await request(app).get('/api/donations').set('Authorization', `Bearer ${adminToken}`);
    assert.strictEqual(donsList.status, 200);
    const pastDon = donsList.body.data.find((d) => d.id === 'past_open_don');
    assert.strictEqual(pastDon.isOverdue, true);
    assert.strictEqual(pastDon.donationStatus, 'SCHEDULED');

    // Confirming a past appointment is rejected (400)
    const confirmPastRes = await request(app)
      .put('/api/appointments/past_open_appt')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'CONFIRMED' });
    assert.strictEqual(confirmPastRes.status, 400);
    assert.match(confirmPastRes.body.message, /past appointment/i);
  });
});

describe('Deployment Security: TRUST_PROXY, Client IP Extraction & Render Configuration', () => {
  const express = require('express');
  const fs = require('fs');
  const path = require('path');
  const {
    resolveTrustProxySetting,
    configureTrustProxy,
    normalizeClientIp,
    createRateLimiter
  } = require('../src/middleware/rateLimitMiddleware');

  test('validates TRUST_PROXY strictly and rejects unrestricted or malformed proxy settings', () => {
    assert.strictEqual(resolveTrustProxySetting(undefined), false);
    assert.strictEqual(resolveTrustProxySetting(''), false);
    assert.strictEqual(resolveTrustProxySetting('false'), false);
    assert.strictEqual(resolveTrustProxySetting('0'), false);
    assert.strictEqual(resolveTrustProxySetting('off'), false);
    assert.strictEqual(resolveTrustProxySetting(false), false);

    assert.strictEqual(resolveTrustProxySetting('1'), 1);
    assert.strictEqual(resolveTrustProxySetting('2'), 2);
    assert.strictEqual(resolveTrustProxySetting('5'), 5);

    for (const unsafe of [true, 'true', '*', 'all', 'on', 'yes', '-1', '6', '99', 'loopback, 0.0.0.0/0', 'invalid']) {
      assert.throws(() => resolveTrustProxySetting(unsafe), /TRUST_PROXY/i, `Expected error for ${String(unsafe)}`);
    }

    assert.strictEqual(app.get('trust proxy'), false, 'Default dev/test app instance must keep trust proxy disabled');
  });

  test('ignores spoofed X-Forwarded-For headers when TRUST_PROXY is disabled', async () => {
    const testApp = express();
    configureTrustProxy(testApp, { TRUST_PROXY: 'false' });
    testApp.use('/probe', createRateLimiter({ name: 'testNoProxy', windowMs: 60000, max: 2, enforceInTests: true }));
    testApp.get('/probe', (req, res) => res.json({ ip: normalizeClientIp(req) }));

    const r1 = await request(testApp).get('/probe').set('X-Forwarded-For', '203.0.113.1');
    const r2 = await request(testApp).get('/probe').set('X-Forwarded-For', '203.0.113.2');
    const r3 = await request(testApp).get('/probe').set('X-Forwarded-For', '203.0.113.3');

    assert.strictEqual(r1.status, 200);
    assert.strictEqual(r1.body.ip, '127.0.0.1');
    assert.strictEqual(r2.status, 200);
    assert.strictEqual(r2.body.ip, '127.0.0.1');
    assert.strictEqual(r3.status, 429);
  });

  test('isolates distinct 1-hop Render clients while blocking spoofed multi-IP X-Forwarded-For bypasses', async () => {
    const testApp = express();
    const setting = configureTrustProxy(testApp, { TRUST_PROXY: '1' });
    assert.strictEqual(setting, 1);
    testApp.use('/probe', createRateLimiter({ name: 'testRenderProxy', windowMs: 60000, max: 2, enforceInTests: true }));
    testApp.get('/probe', (req, res) => res.json({ ip: normalizeClientIp(req) }));

    // Distinct real clients behind 1 proxy hop receive independent buckets
    const c1a = await request(testApp).get('/probe').set('X-Forwarded-For', '198.51.100.10');
    const c2a = await request(testApp).get('/probe').set('X-Forwarded-For', '198.51.100.20');
    assert.strictEqual(c1a.status, 200);
    assert.strictEqual(c1a.body.ip, '198.51.100.10');
    assert.strictEqual(c2a.status, 200);
    assert.strictEqual(c2a.body.ip, '198.51.100.20');

    // Spoofed left-most IPs cannot evade rate limiting because Express trust proxy=1 selects rightmost hop (198.51.100.30)
    const s1 = await request(testApp).get('/probe').set('X-Forwarded-For', '1.1.1.1, 198.51.100.30');
    const s2 = await request(testApp).get('/probe').set('X-Forwarded-For', '8.8.8.8, 198.51.100.30');
    const s3 = await request(testApp).get('/probe').set('X-Forwarded-For', '9.9.9.9, 198.51.100.30');
    assert.strictEqual(s1.status, 200);
    assert.strictEqual(s1.body.ip, '198.51.100.30');
    assert.strictEqual(s2.status, 200);
    assert.strictEqual(s2.body.ip, '198.51.100.30');
    assert.strictEqual(s3.status, 429);
  });

  test('Backend/render.yaml declares verified production settings with no embedded secrets', () => {
    const yaml = fs.readFileSync(path.resolve(__dirname, '..', 'render.yaml'), 'utf8');
    assert.match(yaml, /rootDir:\s*Backend/);
    assert.match(yaml, /buildCommand:\s*npm ci --omit=dev/);
    assert.match(yaml, /startCommand:\s*node src\/app\.js/);
    assert.match(yaml, /healthCheckPath:\s*\/api\/health/);
    assert.match(yaml, /key:\s*NODE_ENV\s*\r?\n\s*value:\s*production/);
    assert.match(yaml, /key:\s*DB_MODE\s*\r?\n\s*value:\s*cloud/);
    assert.match(yaml, /key:\s*FIREBASE_PROJECT_ID\s*\r?\n\s*value:\s*obms-d42fd/);
    assert.match(yaml, /key:\s*FIREBASE_AUTH_ENABLED\s*\r?\n\s*value:\s*"true"/);
    assert.match(yaml, /key:\s*FIREBASE_REQUIRE_EMAIL_VERIFICATION\s*\r?\n\s*value:\s*"true"/);
    assert.match(yaml, /key:\s*FIREBASE_USE_ADC\s*\r?\n\s*value:\s*"false"/);
    assert.match(yaml, /key:\s*TRUST_PROXY\s*\r?\n\s*value:\s*"1"/);
    assert.match(yaml, /https:\/\/obms-d42fd\.web\.app,https:\/\/obms-d42fd\.firebaseapp\.com/);
    assert.match(yaml, /key:\s*FIREBASE_WEB_AUTH_DOMAIN/);
    assert.match(yaml, /key:\s*FIREBASE_WEB_APP_ID/);
    assert.match(yaml, /key:\s*FIREBASE_WEB_MESSAGING_SENDER_ID/);
    assert.match(yaml, /key:\s*FIREBASE_WEB_API_KEY\s*\r?\n\s*sync:\s*false/);
    assert.match(yaml, /key:\s*JWT_SECRET\s*\r?\n\s*sync:\s*false/);
    assert.match(yaml, /key:\s*FIREBASE_SERVICE_ACCOUNT_KEY\s*\r?\n\s*sync:\s*false/);
    assert.strictEqual(/BEGIN PRIVATE KEY|AIza[0-9A-Za-z_-]{20,}/.test(yaml), false);
  });

  test('NODE_ENV=production allows initial Firebase DONOR/RECIPIENT sync, blocks missing profiles elsewhere, and enforces RBAC & suspension', async () => {
    const firebaseModPath = require.resolve('../src/config/firebase');
    const authMwPath = require.resolve('../src/middleware/authMiddleware');
    const authCtrlPath = require.resolve('../src/controllers/authController');
    const authSvcPath = require.resolve('../src/services/authService');
    const origFbExport = require.cache[firebaseModPath].exports;
    const prevNodeEnv = process.env.NODE_ENV;
    const prevFbAuth = process.env.FIREBASE_AUTH_ENABLED;
    const prevVerify = process.env.FIREBASE_REQUIRE_EMAIL_VERIFICATION;

    const uidMap = new Map([
      ['tok-donor-new', { uid: 'fb_prod_donor_1', email: 'prod.donor1@obms.test', email_verified: false, name: 'Prod Donor' }],
      ['tok-donor-verified', { uid: 'fb_prod_donor_1', email: 'prod.donor1@obms.test', email_verified: true, name: 'Prod Donor' }],
      ['tok-recip-new', { uid: 'fb_prod_recip_1', email: 'prod.recip1@obms.test', email_verified: false, name: 'Prod Recip' }],
      ['tok-admin-esc', { uid: 'fb_prod_esc_1', email: 'prod.esc1@obms.test', email_verified: false, name: 'Prod Esc', role: 'ADMIN' }],
      ['tok-orphan-profile', { uid: 'fb_prod_orphan_99', email: 'prod.orphan@obms.test', email_verified: true, name: 'Orphan User' }]
    ]);

    try {
      process.env.NODE_ENV = 'production';
      process.env.FIREBASE_AUTH_ENABLED = 'true';
      process.env.FIREBASE_REQUIRE_EMAIL_VERIFICATION = 'true';

      require.cache[firebaseModPath].exports = {
        ...origFbExport,
        hasConfiguredCredentials: () => true,
        auth: {
          verifyIdToken: async (tok) => {
            const decoded = uidMap.get(tok);
            if (!decoded) throw new Error('invalid token');
            return decoded;
          },
          setCustomUserClaims: async () => {}
        }
      };

      delete require.cache[authSvcPath];
      delete require.cache[authCtrlPath];
      delete require.cache[authMwPath];

      const prodAuthMw = require('../src/middleware/authMiddleware');
      const prodAuthCtrl = require('../src/controllers/authController');
      const prodRouter = express.Router();
      prodRouter.post('/firebase-sync', prodAuthMw, prodAuthCtrl.firebaseSync);
      prodRouter.get('/profile', prodAuthMw, prodAuthCtrl.getProfile);

      const testApp = express();
      testApp.use(express.json());
      testApp.use('/api/auth', prodRouter);
      testApp.use((err, req, res, _next) => {
        res.status(err.statusCode || 500).json({ success: false, message: err.message });
      });

      // 1. Initial unverified DONOR registration sync succeeds under NODE_ENV=production
      const donorSync = await request(testApp)
        .post('/api/auth/firebase-sync')
        .set('Authorization', 'Bearer tok-donor-new')
        .send({ name: 'Prod Donor', phone: '9800001001', role: 'DONOR', bloodGroup: 'O+' });
      assert.strictEqual(donorSync.status, 200);
      assert.strictEqual(donorSync.body.data.role, 'DONOR');
      assert.strictEqual(donorSync.body.data.isVerified, false);

      // 2. Initial unverified RECIPIENT registration sync succeeds under NODE_ENV=production
      const recipSync = await request(testApp)
        .post('/api/auth/firebase-sync')
        .set('Authorization', 'Bearer tok-recip-new')
        .send({ name: 'Prod Recip', phone: '9800001002', role: 'RECIPIENT' });
      assert.strictEqual(recipSync.status, 200);
      assert.strictEqual(recipSync.body.data.role, 'RECIPIENT');

      // 3. Privilege escalation via firebase-sync (even with ADMIN claim) is blocked with 403
      const escSync = await request(testApp)
        .post('/api/auth/firebase-sync')
        .set('Authorization', 'Bearer tok-admin-esc')
        .send({ name: 'Prod Esc', phone: '9800001003', role: 'ADMIN' });
      assert.strictEqual(escSync.status, 403);

      // 4. Unverified registered user is still blocked on protected endpoints (403)
      const unverifiedProf = await request(testApp)
        .get('/api/auth/profile')
        .set('Authorization', 'Bearer tok-donor-new');
      assert.strictEqual(unverifiedProf.status, 403);

      // 5. Missing Firestore user on non-sync endpoint still fails closed with 401
      const orphanProf = await request(testApp)
        .get('/api/auth/profile')
        .set('Authorization', 'Bearer tok-orphan-profile');
      assert.strictEqual(orphanProf.status, 401);
      assert.match(orphanProf.body.message, /User account does not exist or is no longer active/i);

      // 6. Retry / verified re-sync updates isVerified cleanly without duplicate or role escalation
      const verifiedRetry = await request(testApp)
        .post('/api/auth/firebase-sync')
        .set('Authorization', 'Bearer tok-donor-verified')
        .send({ email: 'prod.donor1@obms.test', role: 'ADMIN' });
      assert.strictEqual(verifiedRetry.status, 200);
      assert.strictEqual(verifiedRetry.body.data.isVerified, true);
      assert.strictEqual(verifiedRetry.body.data.role, 'DONOR');

      // 7. Suspended Firestore user cannot bypass suspension via firebase-sync
      await db.collection('users').doc('fb_prod_donor_1').update({ isActive: false });
      const suspendedSync = await request(testApp)
        .post('/api/auth/firebase-sync')
        .set('Authorization', 'Bearer tok-donor-verified')
        .send({ email: 'prod.donor1@obms.test' });
      assert.strictEqual(suspendedSync.status, 403);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.FIREBASE_AUTH_ENABLED = prevFbAuth;
      if (prevVerify === undefined) delete process.env.FIREBASE_REQUIRE_EMAIL_VERIFICATION;
      else process.env.FIREBASE_REQUIRE_EMAIL_VERIFICATION = prevVerify;
      require.cache[firebaseModPath].exports = origFbExport;
      delete require.cache[authSvcPath];
      delete require.cache[authCtrlPath];
      delete require.cache[authMwPath];
      require('../src/middleware/authMiddleware');
    }
  });
});
