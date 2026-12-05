import { describe, test, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import request from 'supertest';

const require = createRequire(import.meta.url);

// Must run inside Firebase Emulators targeting isolated demo project ID
const DEMO_PROJECT_ID = 'demo-obms-local';
process.env.NODE_ENV = 'test';
process.env.DB_MODE = 'emulator';
process.env.FIREBASE_PROJECT_ID = DEMO_PROJECT_ID;
process.env.FIREBASE_AUTH_ENABLED = 'true';
process.env.JWT_SECRET = 'emulator_test_secret_key_that_is_over_32_chars';

const app = require('../../src/app');
const { admin, db, auth, getDatabaseMode } = require('../../src/config/firebase');
const { Timestamp, GeoPoint } = require('firebase-admin/firestore');
const { backupFirestore, restoreFirestore } = require('../../scripts/firestoreBackup');

const AUTH_EMU_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
const FS_EMU_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';

async function emulatorSignUp(email, password) {
  const res = await fetch(`http://${AUTH_EMU_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-key`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message || 'Emulator signup failed');
  return data;
}

describe('OBMS Real Firebase Emulator Integration Suite (demo-obms-local)', () => {
  before(() => {
    assert.strictEqual(getDatabaseMode(), 'emulator');
    assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'FIRESTORE_EMULATOR_HOST must be set');
    assert.ok(process.env.FIREBASE_AUTH_EMULATOR_HOST, 'FIREBASE_AUTH_EMULATOR_HOST must be set');
    assert.ok(db && auth, 'Real Firebase Admin Firestore & Auth SDK instances must be active');
  });

  test('Direct unauthenticated & client Firestore REST calls are denied by Database/firestore.rules', async () => {
    const base = `http://${FS_EMU_HOST}/v1/projects/${DEMO_PROJECT_ID}/databases/(default)/documents`;
    for (const col of ['users', 'donors', 'bloodBanks', 'bloodInventory', 'bloodRequests', 'auditLogs']) {
      const r = await fetch(`${base}/${col}`);
      assert.strictEqual(r.status, 403, `Expected 403 PERMISSION_DENIED on direct read of ${col}, got ${r.status}`);
    }
  });

  test('Firebase Auth Emulator signup, ID token verification, sync, privilege block, email verification, and revocation work end-to-end', async () => {
    const email = `emu.donor.${Date.now()}@obms.test`;
    const password = 'Password@123';
    const signup = await emulatorSignUp(email, password);
    const uid = signup.localId;

    // Attempt self-sync requesting ADMIN privilege -> must be blocked 403
    const escRes = await request(app)
      .post('/api/auth/firebase-sync')
      .set('Authorization', `Bearer ${signup.idToken}`)
      .send({ name: 'Emulator Escalator', phone: '9800000011', role: 'ADMIN' });
    assert.strictEqual(escRes.status, 403);

    // Legitimate initial DONOR sync succeeds (unverified email) and persists to Firestore Emulator
    const syncRes = await request(app)
      .post('/api/auth/firebase-sync')
      .set('Authorization', `Bearer ${signup.idToken}`)
      .send({ name: 'Emulator Donor', phone: '9800000011', role: 'DONOR', bloodGroup: 'O+' });
    assert.strictEqual(syncRes.status, 200);
    assert.strictEqual(syncRes.body.data.role, 'DONOR');

    const storedUser = await db.collection('users').doc(uid).get();
    assert.strictEqual(storedUser.exists, true);
    assert.strictEqual(storedUser.data().email, email);
    assert.strictEqual(storedUser.data().isVerified, false);

    // Server-side email verification guard blocks protected routes while unverified -> 403
    const unverifiedProfile = await request(app)
      .get('/api/users/profile')
      .set('Authorization', `Bearer ${signup.idToken}`);
    assert.strictEqual(unverifiedProfile.status, 403);

    // Mark email verified in Firebase Auth & sign in for verified ID token
    await auth.updateUser(uid, { emailVerified: true });
    const signInRes = await fetch(
      `http://${AUTH_EMU_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-key`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, returnSecureToken: true })
      }
    );
    const signInData = await signInRes.json();
    assert.ok(signInData.idToken);

    const verifiedSync = await request(app)
      .post('/api/auth/firebase-sync')
      .set('Authorization', `Bearer ${signInData.idToken}`)
      .send({ email });
    assert.strictEqual(verifiedSync.status, 200);
    assert.strictEqual(verifiedSync.body.data.isVerified, true);

    const verifiedProfile = await request(app)
      .get('/api/users/profile')
      .set('Authorization', `Bearer ${signInData.idToken}`);
    assert.strictEqual(verifiedProfile.status, 200);

    // Legacy HS256 JWT bypass is rejected when FIREBASE_AUTH_ENABLED=true in emulator
    const { generateToken } = require('../../src/utils/jwt');
    const hs256Token = generateToken({ id: uid, email, role: 'ADMIN' });
    const bypassRes = await request(app)
      .get('/api/admin/dashboard')
      .set('Authorization', `Bearer ${hs256Token}`);
    assert.strictEqual(bypassRes.status, 401);

    // Advance clock past the 1-second JWT `iat` resolution boundary before revoking via logout
    await new Promise((r) => setTimeout(r, 1100));

    // Logout via POST /api/auth/logout revokes Firebase refresh tokens server-side
    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${signInData.idToken}`);
    assert.strictEqual(logoutRes.status, 200);
    assert.strictEqual(logoutRes.body.data.tokenRevoked, true);
    assert.strictEqual(logoutRes.body.data.firebaseTokensRevoked, true);

    // Verify revoked ID token is immediately rejected with 401
    const revokedProfile = await request(app)
      .get('/api/users/profile')
      .set('Authorization', `Bearer ${signInData.idToken}`);
    assert.strictEqual(revokedProfile.status, 401);
  });

  test('Real Firestore Emulator supports concurrent FEFO transactions and atomic rollback', async () => {
    const adminEmail = `emu.admin.${Date.now()}@obms.test`;
    const adminPassword = 'Password@123';
    const adminSignUp = await emulatorSignUp(adminEmail, adminPassword);
    await auth.updateUser(adminSignUp.localId, { emailVerified: true });
    await auth.setCustomUserClaims(adminSignUp.localId, { role: 'ADMIN' });
    const adminLoginRes = await fetch(
      `http://${AUTH_EMU_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-key`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: adminEmail, password: adminPassword, returnSecureToken: true })
      }
    );
    const adminEmu = await adminLoginRes.json();
    await db.collection('users').doc(adminEmu.localId).set({
      userId: adminEmu.localId,
      name: 'Emulator Admin',
      email: adminEmu.email,
      role: 'ADMIN',
      isActive: true,
      isVerified: true,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now()
    });

    await db.collection('bloodBanks').doc('emu_bank_1').set({
      id: 'emu_bank_1',
      name: 'Emulator Blood Bank',
      city: 'Pune',
      contactNumber: '9800000022',
      isVerified: true,
      isActive: true,
      operatingStatus: 'OPEN',
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now()
    });

    const exp = Timestamp.fromDate(new Date(Date.now() + 25 * 86400000));
    await db.collection('bloodInventory').doc('emu_inv_1').set({
      inventoryId: 'emu_inv_1',
      bloodBankId: 'emu_bank_1',
      bloodGroup: 'O-',
      componentType: 'Whole Blood',
      quantity: 3,
      status: 'AVAILABLE',
      screeningStatus: 'CLEARED',
      expiryDate: exp,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now()
    });

    const r1 = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${adminEmu.idToken}`)
      .send({
        bloodGroup: 'O-',
        componentType: 'Whole Blood',
        units_required: 2,
        bloodBankId: 'emu_bank_1',
        hospital: 'Emu Hospital A',
        requiredDate: new Date(Date.now() + 86400000).toISOString().split('T')[0],
        urgency: 'CRITICAL'
      });
    const r2 = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${adminEmu.idToken}`)
      .send({
        bloodGroup: 'O-',
        componentType: 'Whole Blood',
        units_required: 2,
        bloodBankId: 'emu_bank_1',
        hospital: 'Emu Hospital B',
        requiredDate: new Date(Date.now() + 86400000).toISOString().split('T')[0],
        urgency: 'CRITICAL'
      });
    assert.strictEqual(r1.status, 201);
    assert.strictEqual(r2.status, 201);

    const [a1, a2] = await Promise.all([
      request(app).put(`/api/blood-requests/${r1.body.data.id}`).set('Authorization', `Bearer ${adminEmu.idToken}`).send({ status: 'APPROVED' }),
      request(app).put(`/api/blood-requests/${r2.body.data.id}`).set('Authorization', `Bearer ${adminEmu.idToken}`).send({ status: 'APPROVED' })
    ]);
    assert.deepStrictEqual(
      [a1.status, a2.status].sort(),
      [200, 409],
      `Expected [200, 409], got [${a1.status}, ${a2.status}] with bodies: a1=${JSON.stringify(a1.body)}, a2=${JSON.stringify(a2.body)}`
    );

    const loserBody = a1.status === 409 ? a1.body : a2.body;
    assert.match(String(loserBody?.message || ''), /insufficient blood inventory/i);

    const invAfter = (await db.collection('bloodInventory').doc('emu_inv_1').get()).data();
    assert.strictEqual(invAfter.quantity, 1);
    assert.strictEqual(invAfter.status, 'AVAILABLE');
  });

  test('Encrypted backup and restore preserves doc IDs, Timestamps, GeoPoints, DocumentReferences, Bytes, and nested subcollections', async () => {
    const tmpBackupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'obms-emu-bak-'));
    const bakFile = path.join(tmpBackupDir, 'emu-backup.enc.json');
    const passphrase = 'StrongEmulatorBackupKey!2026';

    try {
      const targetBankRef = db.collection('bloodBanks').doc('emu_bank_ref');
      await targetBankRef.set({ name: 'Ref Target Bank', city: 'Pune', isVerified: true, isActive: true });

      const sampleTs = Timestamp.fromDate(new Date('2026-06-15T10:30:00.000Z'));
      const sampleGeo = new GeoPoint(18.5204, 73.8567);
      const sampleBytes = Buffer.from('OBMS-BIN-CHECK');

      const docRef = db.collection('backupTypeCheck').doc('custom_doc_id_42');
      await docRef.set({
        createdAt: sampleTs,
        coordinates: sampleGeo,
        bankRef: targetBankRef,
        payloadBytes: sampleBytes,
        tags: ['A+', 'CLEARED']
      });
      await docRef.collection('nestedHistory').doc('sub_1').set({
        loggedAt: sampleTs,
        action: 'CREATED'
      });

      const bakRes = await backupFirestore({ outFile: bakFile, passphrase, projectId: DEMO_PROJECT_ID });
      assert.ok(fs.existsSync(bakRes.file));

      // Verify file on disk is encrypted (no plaintext custom_doc_id_42 or OBMS-BIN-CHECK visible)
      const rawDisk = fs.readFileSync(bakFile, 'utf8');
      assert.strictEqual(rawDisk.includes('custom_doc_id_42'), false);
      assert.strictEqual(rawDisk.includes('OBMS-BIN-CHECK'), false);

      // Delete document & subcollection in emulator, then restore cleanly
      await docRef.collection('nestedHistory').doc('sub_1').delete();
      await docRef.delete();

      const restRes = await restoreFirestore({ inFile: bakFile, passphrase, projectId: DEMO_PROJECT_ID });
      assert.ok(restRes.restoredDocs >= 2);

      const restoredDoc = await db.collection('backupTypeCheck').doc('custom_doc_id_42').get();
      assert.strictEqual(restoredDoc.exists, true);
      const d = restoredDoc.data();
      assert.ok(d.createdAt instanceof Timestamp);
      assert.strictEqual(d.createdAt.toMillis(), sampleTs.toMillis());
      assert.strictEqual(d.coordinates.latitude, 18.5204);
      assert.strictEqual(d.coordinates.longitude, 73.8567);
      assert.strictEqual(d.bankRef.path, 'bloodBanks/emu_bank_ref');
      assert.strictEqual(Buffer.from(d.payloadBytes).toString('utf8'), 'OBMS-BIN-CHECK');

      const subDoc = await docRef.collection('nestedHistory').doc('sub_1').get();
      assert.strictEqual(subDoc.exists, true);
      assert.strictEqual(subDoc.data().action, 'CREATED');
    } finally {
      fs.rmSync(tmpBackupDir, { recursive: true, force: true });
    }
  });

  test('NODE_ENV=production allows initial Firebase Auth DONOR & RECIPIENT registration sync while blocking missing non-sync profiles', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevRequireVerify = process.env.FIREBASE_REQUIRE_EMAIL_VERIFICATION;
    process.env.NODE_ENV = 'production';
    process.env.FIREBASE_REQUIRE_EMAIL_VERIFICATION = 'true';

    try {
      // 1. Fresh DONOR signup (no Firestore profile yet) -> POST /api/auth/firebase-sync succeeds under NODE_ENV=production
      const donorEmail = `emu.prod.donor.${Date.now()}@obms.test`;
      const donorSignup = await emulatorSignUp(donorEmail, 'Password@123');
      const donorUid = donorSignup.localId;

      const donorSync = await request(app)
        .post('/api/auth/firebase-sync')
        .set('Authorization', `Bearer ${donorSignup.idToken}`)
        .send({ name: 'Prod Emu Donor', phone: '9800002211', role: 'DONOR', bloodGroup: 'A+' });
      assert.strictEqual(donorSync.status, 200, `Expected 200 for production donor sync, got ${donorSync.status}: ${JSON.stringify(donorSync.body)}`);
      assert.strictEqual(donorSync.body.data.role, 'DONOR');
      assert.strictEqual(donorSync.body.data.isVerified, false);

      // Verify both users/{uid} and donors/{uid} were created in Firestore Emulator
      const [uDoc, dDoc] = await Promise.all([
        db.collection('users').doc(donorUid).get(),
        db.collection('donors').doc(donorUid).get()
      ]);
      assert.strictEqual(uDoc.exists, true);
      assert.strictEqual(dDoc.exists, true);
      assert.strictEqual(dDoc.data().bloodGroup, 'A+');

      // 2. Fresh RECIPIENT signup (no Firestore profile yet) -> POST /api/auth/firebase-sync succeeds under NODE_ENV=production
      const recipEmail = `emu.prod.recip.${Date.now()}@obms.test`;
      const recipSignup = await emulatorSignUp(recipEmail, 'Password@123');
      const recipUid = recipSignup.localId;

      const recipSync = await request(app)
        .post('/api/auth/firebase-sync')
        .set('Authorization', `Bearer ${recipSignup.idToken}`)
        .send({ name: 'Prod Emu Recipient', phone: '9800002222', role: 'RECIPIENT' });
      assert.strictEqual(recipSync.status, 200);
      assert.strictEqual(recipSync.body.data.role, 'RECIPIENT');

      const recipDoc = await db.collection('users').doc(recipUid).get();
      assert.strictEqual(recipDoc.exists, true);

      // 3. Unsynced verified Firebase user calling non-sync protected route under NODE_ENV=production is STILL blocked (401)
      const orphanEmail = `emu.prod.orphan.${Date.now()}@obms.test`;
      const orphanSignup = await emulatorSignUp(orphanEmail, 'Password@123');
      await auth.updateUser(orphanSignup.localId, { emailVerified: true });
      const signInRes = await fetch(
        `http://${AUTH_EMU_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-key`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: orphanEmail, password: 'Password@123', returnSecureToken: true })
        }
      );
      const signInData = await signInRes.json();

      const profileRes = await request(app)
        .get('/api/users/profile')
        .set('Authorization', `Bearer ${signInData.idToken}`);
      assert.strictEqual(profileRes.status, 401);
      assert.match(profileRes.body.message, /User account does not exist or is no longer active/i);

      // 4. Retrying sync after email verification (partial registration recovery) creates profile once cleanly
      const recoverySync = await request(app)
        .post('/api/auth/firebase-sync')
        .set('Authorization', `Bearer ${signInData.idToken}`)
        .send({ name: 'Recovered Donor', email: orphanEmail, role: 'ADMIN' });
      // Explicitly requesting ADMIN is still rejected with 403
      assert.strictEqual(recoverySync.status, 403);

      const legitRecoverySync = await request(app)
        .post('/api/auth/firebase-sync')
        .set('Authorization', `Bearer ${signInData.idToken}`)
        .send({ name: 'Recovered Donor', email: orphanEmail });
      assert.strictEqual(legitRecoverySync.status, 200);
      assert.strictEqual(legitRecoverySync.body.data.role, 'DONOR');
      assert.strictEqual(legitRecoverySync.body.data.isVerified, true);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevRequireVerify === undefined) delete process.env.FIREBASE_REQUIRE_EMAIL_VERIFICATION;
      else process.env.FIREBASE_REQUIRE_EMAIL_VERIFICATION = prevRequireVerify;
    }
  });
});
