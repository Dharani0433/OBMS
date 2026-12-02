const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const request = require('supertest');

process.env.NODE_ENV = 'test';
process.env.DB_MODE = 'mock';
process.env.JWT_SECRET = 'test_m2_secret_key_that_is_very_secure_123';

const app = require('../src/app');
const { admin, db, resolveDatabaseConfig } = require('../src/config/firebase');
const { createUserAccount } = require('../src/services/authService');
const { generateToken } = require('../src/utils/jwt');

const resetMockDatabase = () => {
  if (db && typeof db._clearAll === 'function') {
    db._clearAll();
  }
};

const seedUser = async ({
  id,
  name,
  email,
  phone,
  role,
  password = 'Password@123',
  isActive = true,
  isVerified = true,
  bloodBankId = null
}) => {
  const { user } = await createUserAccount({
    name,
    email,
    phone,
    password,
    role,
    bloodBankId,
    isVerified,
    actorId: 'TEST_SEEDER'
  });
  await db.collection('users').doc(user.id).update({ isActive, tokenVersion: 1 });
  const token = generateToken({ id: user.id, email: user.email, role, tokenVersion: 1 });
  return { user, token };
};

describe('Milestone 2 Security & API Regressions', () => {
  beforeEach(() => {
    resetMockDatabase();
  });

  test('Blocks live cloud Firestore in test environment even if ALLOW_LIVE_FIREBASE_TESTS=true', () => {
    assert.throws(
      () =>
        resolveDatabaseConfig({
          NODE_ENV: 'test',
          NODE_TEST_CONTEXT: '1',
          DB_MODE: 'cloud',
          ALLOW_LIVE_FIREBASE_TESTS: 'true',
          FIREBASE_PROJECT_ID: 'obms-d42fd'
        }),
      /blocked from connecting to live Cloud Firestore/i
    );
  });

  test('GET /api/public/stats returns PII-free aggregate counts and honest database mode', async () => {
    const res = await request(app).get('/api/public/stats');
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.data.databaseMode, 'mock');
    assert.strictEqual(res.body.data.isLiveData, false);
    assert.strictEqual(typeof res.body.data.registeredDonors, 'number');
    assert.strictEqual(typeof res.body.data.verifiedBloodBanks, 'number');
    assert.strictEqual(typeof res.body.data.availableBloodUnits, 'number');
    assert.strictEqual(typeof res.body.data.completedDonations, 'number');
    assert.strictEqual(res.body.data.users, undefined);
    assert.strictEqual(res.body.data.emails, undefined);
  });

  test('GET /api/auth/config reports JWT mode cleanly when Firebase Auth is not enabled', async () => {
    const res = await request(app).get('/api/auth/config');
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.data.firebaseAuthEnabled, false);
    assert.strictEqual(res.body.data.authProviderMode, 'backend-jwt');
    assert.strictEqual(res.body.data.firebaseWebConfig, null);
  });

  test('Quarantine release and public inventory scoping enforce strict safety gates', async () => {
    await db.collection('bloodBanks').doc('m2_bank_verified').set({
      id: 'm2_bank_verified',
      name: 'M2 Verified City Bank',
      city: 'Pune',
      contactNumber: '9000000001',
      isVerified: true,
      isActive: true,
      operatingStatus: 'OPEN'
    });
    await db.collection('bloodBanks').doc('m2_bank_unverified').set({
      id: 'm2_bank_unverified',
      name: 'M2 Pending Bank',
      city: 'Pune',
      contactNumber: '9000000002',
      isVerified: false,
      isActive: true,
      operatingStatus: 'OPEN'
    });

    const { token: staffToken } = await seedUser({
      id: 'staff_m2_1',
      name: 'Bank Staff M2',
      email: 'staffm2_1@obms.test',
      phone: '9111111111',
      role: 'STAFF',
      isVerified: true,
      bloodBankId: 'm2_bank_verified'
    });

    const { token: adminToken } = await seedUser({
      id: 'admin_m2_1',
      name: 'Admin User M2',
      email: 'adminm2_1@obms.test',
      phone: '9222222222',
      role: 'ADMIN',
      isVerified: true
    });

    // Staff adds batch claiming status AVAILABLE — must be forced to QUARANTINE
    const createRes = await request(app)
      .post('/api/blood/inventory')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        bloodBankId: 'm2_bank_verified',
        bloodGroup: 'O+',
        componentType: 'WHOLE BLOOD',
        quantity: 4,
        status: 'AVAILABLE'
      });

    assert.strictEqual(createRes.status, 201);
    assert.strictEqual(createRes.body.data.status, 'QUARANTINE');
    const batchId = createRes.body.data.id;

    // Staff attempts bypass via PUT /api/blood/inventory/:id without ttiStatus === 'NEGATIVE'
    const bypassRes = await request(app)
      .put(`/api/blood/inventory/${batchId}`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        status: 'AVAILABLE',
        screeningPassed: true
      });
    assert.strictEqual(bypassRes.status, 400);

    // Public view must NOT see the quarantined batch
    const publicBefore = await request(app).get('/api/blood/inventory?bloodBankId=m2_bank_verified');
    assert.strictEqual(publicBefore.status, 200);
    assert.strictEqual(publicBefore.body.data.length, 0);

    // Staff view SHOULD see the quarantined batch in their bank
    const staffView = await request(app)
      .get('/api/blood/inventory')
      .set('Authorization', `Bearer ${staffToken}`);
    assert.strictEqual(staffView.status, 200);
    assert.strictEqual(staffView.body.data.length, 1);
    assert.strictEqual(staffView.body.data[0].status, 'QUARANTINE');

    // Also seed an AVAILABLE batch on unverified bank via Admin
    const unvCreate = await request(app)
      .post('/api/blood/inventory')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        bloodBankId: 'm2_bank_unverified',
        bloodGroup: 'A+',
        componentType: 'PLASMA',
        quantity: 2
      });
    assert.strictEqual(unvCreate.status, 201);
    const unvBatchId = unvCreate.body.data.id;
    const unvRelease = await request(app)
      .put(`/api/blood/inventory/${unvBatchId}/release`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        screeningPassed: true,
        ttiStatus: 'NEGATIVE',
        screeningNotes: 'Cleared in unverified bank'
      });
    assert.strictEqual(unvRelease.status, 200);

    // Properly release the verified bank batch
    const relRes = await request(app)
      .put(`/api/blood/inventory/${batchId}/release`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        screeningPassed: true,
        ttiStatus: 'NEGATIVE',
        screeningNotes: 'TTI panel negative lab #42'
      });
    assert.strictEqual(relRes.status, 200);
    assert.strictEqual(relRes.body.data.status, 'AVAILABLE');

    // Public inventory sees verified bank batch, NEVER unverified bank batch
    const publicVerified = await request(app).get('/api/blood/inventory?bloodBankId=m2_bank_verified');
    assert.strictEqual(publicVerified.status, 200);
    assert.strictEqual(publicVerified.body.data.length, 1);
    assert.strictEqual(publicVerified.body.data[0].id, batchId);

    const publicUnverified = await request(app).get('/api/blood/inventory?bloodBankId=m2_bank_unverified');
    assert.strictEqual(publicUnverified.status, 200);
    assert.strictEqual(publicUnverified.body.data.length, 0);
  });

  test('GET /api/recipients/requests scopes STAFF callers to their assigned bloodBankId', async () => {
    await db.collection('bloodBanks').doc('bank_a').set({
      id: 'bank_a',
      name: 'Bank A',
      city: 'Pune',
      contactNumber: '9000000011',
      isVerified: true,
      isActive: true
    });
    await db.collection('bloodBanks').doc('bank_b').set({
      id: 'bank_b',
      name: 'Bank B',
      city: 'Pune',
      contactNumber: '9000000012',
      isVerified: true,
      isActive: true
    });

    const { token: staffToken } = await seedUser({
      id: 'staff_bank_a',
      name: 'Staff Bank A',
      email: 'staffa@obms.test',
      phone: '9333333333',
      role: 'STAFF',
      isVerified: true,
      bloodBankId: 'bank_a'
    });

    await db.collection('bloodRequests').doc('req_bank_a').set({
      id: 'req_bank_a',
      recipientId: 'rec_1',
      patientName: 'Patient A',
      bloodGroup: 'B+',
      unitsNeeded: 2,
      urgency: 'HIGH',
      requestStatus: 'PENDING',
      bloodBankId: 'bank_a',
      createdAt: admin.firestore.Timestamp.now()
    });
    await db.collection('bloodRequests').doc('req_bank_b').set({
      id: 'req_bank_b',
      recipientId: 'rec_2',
      patientName: 'Patient B',
      bloodGroup: 'O-',
      unitsNeeded: 1,
      urgency: 'CRITICAL',
      requestStatus: 'PENDING',
      bloodBankId: 'bank_b',
      createdAt: admin.firestore.Timestamp.now()
    });

    const res = await request(app)
      .get('/api/recipients/requests')
      .set('Authorization', `Bearer ${staffToken}`);

    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.data.length, 1);
    assert.strictEqual(res.body.data[0].id, 'req_bank_a');
  });
});
