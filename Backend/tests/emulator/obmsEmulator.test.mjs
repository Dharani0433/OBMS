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

  test('Direct unauthenticated & client Firestore REST calls are denied by Database/firestore.rules (including OBMS 3.3 collections)', async () => {
    const base = `http://${FS_EMU_HOST}/v1/projects/${DEMO_PROJECT_ID}/databases/(default)/documents`;
    for (const col of [
      'users',
      'donors',
      'bloodBanks',
      'bloodInventory',
      'bloodRequests',
      'bloodRequestMessages',
      'organizations',
      'organizationMembers',
      'organizationInvitations',
      'auditLogs'
    ]) {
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
      assert.strictEqual(legitRecoverySync.body.data.role, 'USER');
      assert.strictEqual(legitRecoverySync.body.data.isVerified, true);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevRequireVerify === undefined) delete process.env.FIREBASE_REQUIRE_EMAIL_VERIFICATION;
      else process.env.FIREBASE_REQUIRE_EMAIL_VERIFICATION = prevRequireVerify;
    }
  });

  test('Full 14-step Operational Acceptance Workflow in isolated Firebase Emulator (Org Onboarding, Invites, Donation Screening Release, Coordination & Audit)', async () => {
    async function registerAndVerifyEmuUser({ name, email, phone = '9800001111' }) {
      const pass = 'Pass@12345';
      const signup = await emulatorSignUp(email, pass);
      const syncInitial = await request(app)
        .post('/api/auth/firebase-sync')
        .set('Authorization', `Bearer ${signup.idToken}`)
        .send({ name, email, phone });
      assert.strictEqual(syncInitial.status, 200);
      assert.strictEqual(syncInitial.body.data.role, 'USER');
      await auth.updateUser(signup.localId, { emailVerified: true });
      const signInRes = await fetch(
        `http://${AUTH_EMU_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-key`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password: pass, returnSecureToken: true })
        }
      );
      const signIn = await signInRes.json();
      await request(app).post('/api/auth/firebase-sync').set('Authorization', `Bearer ${signIn.idToken}`).send({ email });
      return { uid: signup.localId, idToken: signIn.idToken, email, pass };
    }

    async function refreshEmuToken(email, pass) {
      const r = await fetch(
        `http://${AUTH_EMU_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-key`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password: pass, returnSecureToken: true })
        }
      );
      return (await r.json()).idToken;
    }

    const ts = Date.now();
    // Provision Admin
    const adminSignUp = await emulatorSignUp(`accept.admin.${ts}@obms.test`, 'AdminPass@123');
    await auth.updateUser(adminSignUp.localId, { emailVerified: true });
    await auth.setCustomUserClaims(adminSignUp.localId, { role: 'ADMIN' });
    await db.collection('users').doc(adminSignUp.localId).set({
      userId: adminSignUp.localId,
      name: 'Acceptance Admin',
      email: `accept.admin.${ts}@obms.test`,
      role: 'ADMIN',
      isActive: true,
      isVerified: true,
      tokenVersion: 0,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now()
    });
    const adminToken = await refreshEmuToken(`accept.admin.${ts}@obms.test`, 'AdminPass@123');

    // Step 1-3: Public user, Blood Bank rep, Hospital rep register and verify email
    const donorUser = await registerAndVerifyEmuUser({ name: 'Public Donor Member', email: `accept.donor.${ts}@obms.test` });
    const bankRep = await registerAndVerifyEmuUser({ name: 'Bank Lead', email: `accept.bankrep.${ts}@obms.test` });
    const hospRep = await registerAndVerifyEmuUser({ name: 'Hospital Lead', email: `accept.hosprep.${ts}@obms.test` });
    const bankStaffUser = await registerAndVerifyEmuUser({ name: 'Invited Bank Staff', email: `accept.bankstaff.${ts}@obms.test` });
    const hospStaffUser = await registerAndVerifyEmuUser({ name: 'Invited Hospital Staff', email: `accept.hospstaff.${ts}@obms.test` });

    // Synthetic TEST_BANK_001 remains non-verifiable
    await db.collection('bloodBanks').doc('TEST_BANK_001').set({
      id: 'TEST_BANK_001',
      name: 'Test Seed Fixture Bank',
      city: 'Pune',
      isVerified: false,
      isActive: true,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now()
    });
    const testVerifyFail = await request(app)
      .put('/api/blood-banks/TEST_BANK_001')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isVerified: true });
    assert.strictEqual(testVerifyFail.status, 400);

    const bankApply = await request(app)
      .post('/api/organizations/apply')
      .set('Authorization', `Bearer ${bankRep.idToken}`)
      .send({
        name: `Lifecare Blood Centre ${ts}`,
        organizationType: 'BLOOD_BANK',
        officialEmail: bankRep.email,
        phone: '+91 20 2600 1000',
        city: 'Pune',
        state: 'Maharashtra',
        operatingHours: '24 Hours',
        licenseNumber: `MH-SBTC-${ts}`
      });
    assert.strictEqual(bankApply.status, 201);
    const bankOrgId = bankApply.body.data.id;

    // Pending org cannot create inventory
    const prematureWrite = await request(app)
      .post('/api/blood/inventory')
      .set('Authorization', `Bearer ${bankRep.idToken}`)
      .send({ bloodBankId: 'bank-any', bloodGroup: 'O+', componentType: 'Whole Blood', quantity: 2 });
    assert.strictEqual(prematureWrite.status, 403);

    const hospApply = await request(app)
      .post('/api/organizations/apply')
      .set('Authorization', `Bearer ${hospRep.idToken}`)
      .send({
        name: `Sahyadri Emu Hospital ${ts}`,
        organizationType: 'HOSPITAL',
        officialEmail: hospRep.email,
        phone: '+91 20 2600 2000',
        city: 'Pune',
        state: 'Maharashtra',
        operatingHours: '24 Hours',
        licenseNumber: `MH-HOSP-${ts}`
      });
    assert.strictEqual(hospApply.status, 201);
    const hospOrgId = hospApply.body.data.id;

    // Step 4: Admin requests correction on Hospital -> Hospital resubmits -> Admin approves both
    const reqCorr = await request(app)
      .put(`/api/organizations/${hospOrgId}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'REQUEST_CORRECTION', note: 'Confirm emergency wing landline.' });
    assert.strictEqual(reqCorr.status, 200);
    const resubHosp = await request(app)
      .put(`/api/organizations/${hospOrgId}/resubmit`)
      .set('Authorization', `Bearer ${hospRep.idToken}`)
      .send({ phone: '+91 20 2600 2001', resubmissionNote: 'Confirmed trauma wing number.' });
    assert.strictEqual(resubHosp.status, 200);

    const verifyBank = await request(app)
      .put(`/api/organizations/${bankOrgId}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'VERIFY', note: 'Verified bank license in emulator suite.' });
    assert.strictEqual(verifyBank.status, 200);
    const linkedBankId = verifyBank.body.data.linkedBloodBankId;
    assert.ok(linkedBankId);

    const verifyHosp = await request(app)
      .put(`/api/organizations/${hospOrgId}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'VERIFY', note: 'Verified hospital license in emulator suite.' });
    assert.strictEqual(verifyHosp.status, 200);

    // Public directory shows new bank and excludes TEST_BANK_001
    const pubDir = await request(app).get('/api/blood-banks?verifiedOnly=true');
    assert.strictEqual(pubDir.status, 200);
    assert.strictEqual(pubDir.body.data.some((b) => b.id === linkedBankId), true);
    assert.strictEqual(pubDir.body.data.some((b) => b.id === 'TEST_BANK_001'), false);

    // Step 5-6: Managers invite staff -> staff accept & receive scoped roles
    const bankRepFresh = await refreshEmuToken(bankRep.email, bankRep.pass);
    const hospRepFresh = await refreshEmuToken(hospRep.email, hospRep.pass);

    const invBankStaff = await request(app)
      .post(`/api/organizations/${bankOrgId}/invitations`)
      .set('Authorization', `Bearer ${bankRepFresh}`)
      .send({ email: bankStaffUser.email, role: 'STAFF' });
    assert.strictEqual(invBankStaff.status, 201);

    const invHospStaff = await request(app)
      .post(`/api/organizations/${hospOrgId}/invitations`)
      .set('Authorization', `Bearer ${hospRepFresh}`)
      .send({ email: hospStaffUser.email, role: 'HOSPITAL' });
    assert.strictEqual(invHospStaff.status, 201);

    // Replay / wrong user / cross-org guard checks
    const crossAccept = await request(app)
      .post('/api/organizations/invitations/accept')
      .set('Authorization', `Bearer ${hospStaffUser.idToken}`)
      .send({ inviteCode: invBankStaff.body.data.inviteCode });
    assert.strictEqual(crossAccept.status, 403);

    const acceptBankStaff = await request(app)
      .post('/api/organizations/invitations/accept')
      .set('Authorization', `Bearer ${bankStaffUser.idToken}`)
      .send({ inviteCode: invBankStaff.body.data.inviteCode });
    assert.strictEqual(acceptBankStaff.status, 200);
    assert.strictEqual(acceptBankStaff.body.data.role, 'STAFF');
    assert.strictEqual(acceptBankStaff.body.data.bloodBankId, linkedBankId);

    const acceptHospStaff = await request(app)
      .post('/api/organizations/invitations/accept')
      .set('Authorization', `Bearer ${hospStaffUser.idToken}`)
      .send({ inviteCode: invHospStaff.body.data.inviteCode });
    assert.strictEqual(acceptHospStaff.status, 200);
    assert.strictEqual(acceptHospStaff.body.data.role, 'HOSPITAL');

    const staffToken = await refreshEmuToken(bankStaffUser.email, bankStaffUser.pass);
    const hospStaffToken = await refreshEmuToken(hospStaffUser.email, hospStaffUser.pass);

    // Step 7-8: Public donor completes donor profile, books appointment -> Staff confirms; overdue appt cannot be confirmed -> rescheduled
    const donorProfileUpd = await request(app)
      .put('/api/donors/profile')
      .set('Authorization', `Bearer ${donorUser.idToken}`)
      .send({ bloodGroup: 'O+', weightKg: 68, city: 'Pune' });
    assert.strictEqual(donorProfileUpd.status, 200);

    const tomorrow = new Date(Date.now() + 86400000).toISOString().split('T')[0];
    const dayAfter = new Date(Date.now() + 2 * 86400000).toISOString().split('T')[0];
    const bookRes = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${donorUser.idToken}`)
      .send({ bloodBankId: linkedBankId, appointmentDate: tomorrow, appointmentTime: '10:30' });
    assert.strictEqual(bookRes.status, 201);
    const apptId = bookRes.body.data.id;

    // Duplicate slot rejected 409
    const dupBook = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${donorUser.idToken}`)
      .send({ bloodBankId: linkedBankId, appointmentDate: tomorrow, appointmentTime: '10:30' });
    assert.strictEqual(dupBook.status, 409);

    const confirmRes = await request(app)
      .put(`/api/appointments/${apptId}`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ status: 'CONFIRMED' });
    assert.strictEqual(confirmRes.status, 200);
    assert.strictEqual(confirmRes.body.data.status, 'CONFIRMED');

    // Overdue appointment seeded -> confirm fails 400 -> reschedule succeeds + notifies donor
    await db.collection('appointments').doc(`emu_past_${ts}`).set({
      appointmentId: `emu_past_${ts}`,
      donorId: donorUser.uid,
      bloodBankId: linkedBankId,
      appointmentDate: Timestamp.fromDate(new Date('2020-01-15')),
      appointmentTime: '09:00',
      appointmentStatus: 'SCHEDULED',
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now()
    });
    const pastConfirm = await request(app)
      .put(`/api/appointments/emu_past_${ts}`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ status: 'CONFIRMED' });
    assert.strictEqual(pastConfirm.status, 400);

    const reschedPast = await request(app)
      .put(`/api/appointments/emu_past_${ts}`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ appointmentDate: dayAfter, appointmentTime: '12:00' });
    assert.strictEqual(reschedPast.status, 200);
    assert.strictEqual(reschedPast.body.data.isOverdue, false);

    // Step 9: Staff records donation, adds inventory to QUARANTINE, releases after screening
    const donRes = await request(app)
      .post('/api/donations')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        donorId: donorUser.uid,
        bloodBankId: linkedBankId,
        bloodGroup: 'O+',
        component: 'Whole Blood',
        units: 2,
        donationDate: new Date().toISOString().split('T')[0],
        status: 'COMPLETED'
      });
    assert.strictEqual(donRes.status, 201);

    const expiry = new Date(Date.now() + 30 * 86400000).toISOString().split('T')[0];
    const addInv = await request(app)
      .post('/api/blood/inventory')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        bloodBankId: linkedBankId,
        bloodGroup: 'O+',
        componentType: 'Whole Blood',
        quantity: 2,
        expiryDate: expiry,
        batchNumber: `BATCH-${ts}`
      });
    assert.strictEqual(addInv.status, 201);
    assert.strictEqual(addInv.body.data.status, 'QUARANTINE');
    const invId = addInv.body.data.id;

    // Cross-organization write denied: hospital staff cannot release blood bank quarantine batch
    const crossRelease = await request(app)
      .put(`/api/blood/inventory/${invId}/release`)
      .set('Authorization', `Bearer ${hospStaffToken}`)
      .send({ screeningPassed: true, ttiStatus: 'NEGATIVE' });
    assert.strictEqual(crossRelease.status, 403);

    const releaseInv = await request(app)
      .put(`/api/blood/inventory/${invId}/release`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ screeningPassed: true, ttiStatus: 'NEGATIVE', screeningNotes: 'ELISA cleared' });
    assert.strictEqual(releaseInv.status, 200);
    assert.strictEqual(releaseInv.body.data.status, 'AVAILABLE');

    // Step 10-14: Hospital submits request requiring >2 units (insufficient stock -> refuse direct APPROVE), communicates, gets stocked/approved at 2 units, fulfilled, receipt confirmed
    const hospReq = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${hospStaffToken}`)
      .send({
        blood_group: 'O+',
        component: 'Whole Blood',
        units_required: 2,
        bloodBankId: linkedBankId,
        hospital: `Sahyadri Emu Hospital ${ts}`,
        location: 'Pune',
        urgency: 'HIGH',
        required_date: tomorrow,
        notes: 'Surgical backup'
      });
    assert.strictEqual(hospReq.status, 201);
    const hospReqId = hospReq.body.data.id;

    // Public unstocked request test (B- missing at bank -> APPROVED refused 409; ACKNOWLEDGE & WAITING_FOR_STOCK succeed!)
    const unstockedReq = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${donorUser.idToken}`)
      .send({
        blood_group: 'B-',
        component: 'Whole Blood',
        units_required: 3,
        bloodBankId: linkedBankId,
        hospital: 'City Clinic',
        location: 'Pune',
        urgency: 'NORMAL',
        required_date: tomorrow
      });
    assert.strictEqual(unstockedReq.status, 201);
    const noStockApprove = await request(app)
      .put(`/api/blood-requests/${unstockedReq.body.data.id}`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ status: 'APPROVED' });
    assert.strictEqual(noStockApprove.status, 409);

    const ackWait = await request(app)
      .post(`/api/blood-requests/${unstockedReq.body.data.id}/respond`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ action: 'WAITING_FOR_STOCK', message: 'Awaiting donor clearance for B- units.' });
    assert.strictEqual(ackWait.status, 200);
    assert.strictEqual(ackWait.body.data.request.coordinationStatus, 'WAITING_FOR_STOCK');

    // Hospital request acknowledged, messaged, approved (atomic allocation), fulfilled & receipt confirmed
    const hospAck = await request(app)
      .post(`/api/blood-requests/${hospReqId}/respond`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ action: 'ACKNOWLEDGE', message: 'Cross-match desk preparing 2 units.' });
    assert.strictEqual(hospAck.status, 200);

    const hospMsg = await request(app)
      .post(`/api/blood-requests/${hospReqId}/messages`)
      .set('Authorization', `Bearer ${hospStaffToken}`)
      .send({ message: 'Courier arriving at 11:00 AM.', messageType: 'COLLECTION_COORDINATION' });
    assert.strictEqual(hospMsg.status, 201);

    const approveHospReq = await request(app)
      .put(`/api/blood-requests/${hospReqId}`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ status: 'APPROVED' });
    assert.strictEqual(approveHospReq.status, 200);
    assert.strictEqual(approveHospReq.body.data.requestStatus, 'APPROVED');

    const fulfillHospReq = await request(app)
      .put(`/api/blood-requests/${hospReqId}`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ status: 'FULFILLED' });
    assert.strictEqual(fulfillHospReq.status, 200);

    const receiptConfirm = await request(app)
      .post(`/api/blood-requests/${hospReqId}/confirm-receipt`)
      .set('Authorization', `Bearer ${hospStaffToken}`)
      .send({ note: '2 sealed O+ units verified on receipt.' });
    assert.strictEqual(receiptConfirm.status, 200);
    assert.ok(receiptConfirm.body.data.request.hospitalReceiptConfirmedAt);

    // Step 14: Verify notifications & audit logs (redacted invite codes!)
    const donorNotifs = await request(app).get('/api/notifications').set('Authorization', `Bearer ${donorUser.idToken}`);
    assert.strictEqual(donorNotifs.status, 200);
    assert.ok(donorNotifs.body.data.some((n) => /Rescheduled|Waiting/i.test(`${n.title} ${n.message}`)));

    const hospNotifs = await request(app).get('/api/notifications').set('Authorization', `Bearer ${hospStaffToken}`);
    assert.strictEqual(hospNotifs.status, 200);
    assert.ok(hospNotifs.body.data.length >= 2);

    const auditCheck = await request(app).get('/api/admin/audit-logs?limit=50').set('Authorization', `Bearer ${adminToken}`);
    assert.strictEqual(auditCheck.status, 200);
    const auditJson = JSON.stringify(auditCheck.body.data);
    assert.strictEqual(auditJson.includes(invBankStaff.body.data.inviteCode), false);
    assert.ok(auditJson.includes('VERIFY_ORGANIZATION') && auditJson.includes('CONFIRM_HOSPITAL_RECEIPT'));

    // Revoke invited hospital staff -> verify immediate role demotion & denial of hospital/organization resources
    const revMember = await request(app)
      .delete(`/api/organizations/${hospOrgId}/members/${hospOrgId}_${hospStaffUser.uid}`)
      .set('Authorization', `Bearer ${hospRepFresh}`);
    assert.strictEqual(revMember.status, 200);

    const revokedProfile = await request(app).get('/api/users/profile').set('Authorization', `Bearer ${hospStaffToken}`);
    assert.strictEqual(revokedProfile.status, 200);
    assert.strictEqual(revokedProfile.body.data.role, 'USER');
    assert.strictEqual(revokedProfile.body.data.organizationId, null);

    const revokedRosterCall = await request(app)
      .get(`/api/organizations/${hospOrgId}/members`)
      .set('Authorization', `Bearer ${hospStaffToken}`);
    assert.strictEqual(revokedRosterCall.status, 403);

    const revokedOrgReqCall = await request(app)
      .get(`/api/blood-requests/${hospReqId}/details`)
      .set('Authorization', `Bearer ${hospStaffToken}`);
    assert.strictEqual(revokedOrgReqCall.status, 403);
  });
});
