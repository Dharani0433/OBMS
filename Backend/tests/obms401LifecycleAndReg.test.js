const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const request = require('supertest');

process.env.NODE_ENV = 'test';
process.env.DB_MODE = 'mock';
process.env.FIREBASE_AUTH_ENABLED = 'false';
process.env.JWT_SECRET = 'test_jwt_secret_for_obms_v401_lifecycle';

const app = require('../src/app');
const { db, admin } = require('../src/config/firebase');
const { generateToken } = require('../src/utils/jwt');
const authService = require('../src/services/authService');

describe('OBMS v4.0.1 — Account Recovery, Lifecycle Deletion, Safe Re-Registration & 3-Option Registration', () => {
  let adminToken;
  let adminUid = 'admin_v401_1';
  let publicToken;
  let publicUid = 'pub_v401_1';

  const seedUser = async (id, data = {}) => {
    const now = admin.firestore.Timestamp.now();
    await db.collection('users').doc(id).set({
      userId: id,
      firebaseUid: id,
      name: data.name || 'Test User',
      email: data.email || `${id}@obms.test`,
      phone: data.phone || '+919876500001',
      role: data.role || 'USER',
      isActive: data.isActive !== undefined ? data.isActive : true,
      isVerified: data.isVerified !== undefined ? data.isVerified : true,
      tokenVersion: 0,
      createdAt: now,
      updatedAt: now,
      ...data
    });
  };

  beforeEach(async () => {
    if (typeof db.reset === 'function') db.reset();
    await seedUser(adminUid, { name: 'Platform Admin', email: 'admin401@obms.test', role: 'ADMIN' });
    await seedUser(publicUid, { name: 'Public Member', email: 'pub401@obms.test', role: 'USER' });

    adminToken = generateToken({ id: adminUid, email: 'admin401@obms.test', role: 'ADMIN', tokenVersion: 0 });
    publicToken = generateToken({ id: publicUid, email: 'pub401@obms.test', role: 'USER', tokenVersion: 0 });
  });

  afterEach(() => {
    process.env.FIREBASE_AUTH_ENABLED = 'false';
    delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
  });

  it('allows an email-verified Firebase user with missing Firestore profile to submit a recovery request and blocks unverified/privileged/tombstoned ones', async () => {
    // 1. Direct service guard: unverified email is rejected
    await assert.rejects(
      () =>
        authService.submitProfileRecoveryRequest({
          uid: 'orphan_unverified_1',
          email: 'unverified@obms.test',
          emailVerified: false,
          reason: 'Lost profile'
        }),
      (err) => err.statusCode === 403 && err.code === 'EMAIL_VERIFICATION_REQUIRED'
    );

    // 2. Direct service guard: missing profile with prior PROVISION_ADMIN_FIREBASE log is blocked as privileged
    await db.collection('auditLogs').doc('audit_priv_hist_1').set({
      userId: 'admin_sys',
      action: 'PROVISION_ADMIN_FIREBASE',
      entity: 'users',
      entityId: 'orphan_admin_uid',
      metadata: { role: 'ADMIN' }
    });
    await assert.rejects(
      () =>
        authService.submitProfileRecoveryRequest({
          uid: 'orphan_admin_uid',
          email: 'lostadmin@obms.test',
          emailVerified: true
        }),
      (err) => err.statusCode === 403 && err.code === 'PRIVILEGED_PROFILE_RECOVERY_REQUIRED'
    );
    await assert.rejects(
      () =>
        authService.restoreMissingPublicProfile({
          targetUid: 'orphan_admin_uid',
          adminUserId: adminUid
        }),
      (err) => err.statusCode === 403 && err.code === 'PRIVILEGED_PROFILE_RECOVERY_REQUIRED'
    );

    // 3. Direct service guard: deactivated tombstone is blocked from self-service recovery
    await db.collection('deletedAccounts').doc('orphan_tomb_uid').set({
      uid: 'orphan_tomb_uid',
      emailHash: 'deadbeef',
      previousRole: 'USER',
      reason: 'Deactivated by user'
    });
    await assert.rejects(
      () =>
        authService.submitProfileRecoveryRequest({
          uid: 'orphan_tomb_uid',
          email: 'tomb@obms.test',
          emailVerified: true
        }),
      (err) => err.statusCode === 403 && err.code === 'ACCOUNT_DEACTIVATED_OR_DELETED'
    );

    // 4. Verified public UID with missing Firestore profile & existing linked history can submit recovery request via HTTP
    const missingUid = 'orphan_public_uid_401';
    const now = admin.firestore.Timestamp.now();
    await db.collection('donors').doc(missingUid).set({
      donorId: missingUid,
      userId: missingUid,
      bloodGroup: 'O+',
      totalDonations: 2,
      isActive: true,
      createdAt: now
    });
    await db.collection('bloodRequests').doc('req_orphan_1').set({
      requesterId: missingUid,
      bloodGroup: 'O+',
      unitsRequired: 1,
      status: 'PENDING',
      createdAt: now
    });

    // Simulate Firebase primary auth in NODE_ENV=production for pending-profile HTTP middleware check
    const firebaseModPath = require.resolve('../src/config/firebase');
    const authMwPath = require.resolve('../src/middleware/authMiddleware');
    const authCtrlPath = require.resolve('../src/controllers/authController');
    const authSvcPath = require.resolve('../src/services/authService');
    const origFbExport = require.cache[firebaseModPath].exports;
    const prevNodeEnv = process.env.NODE_ENV;
    const prevFbAuth = process.env.FIREBASE_AUTH_ENABLED;
    const prevVerify = process.env.FIREBASE_REQUIRE_EMAIL_VERIFICATION;

    try {
      process.env.NODE_ENV = 'production';
      process.env.FIREBASE_AUTH_ENABLED = 'true';
      process.env.FIREBASE_REQUIRE_EMAIL_VERIFICATION = 'true';

      require.cache[firebaseModPath].exports = {
        ...origFbExport,
        hasConfiguredCredentials: () => true,
        auth: {
          verifyIdToken: async (tok) => {
            if (tok === 'fb_orphan_tok') {
              return { uid: missingUid, email: 'lostuser@obms.test', email_verified: true, name: 'Lost User' };
            }
            if (tok === 'fb_unverified_tok') {
              return { uid: missingUid, email: 'lostuser@obms.test', email_verified: false, name: 'Lost User' };
            }
            throw new Error('bad token');
          },
          getUser: async (uid) => ({
            uid,
            email: 'lostuser@obms.test',
            emailVerified: true,
            disabled: false,
            displayName: 'Lost User',
            customClaims: {}
          }),
          setCustomUserClaims: async () => {}
        }
      };

      delete require.cache[authSvcPath];
      delete require.cache[authCtrlPath];
      delete require.cache[authMwPath];

      const prodAuthMw = require('../src/middleware/authMiddleware');
      const prodAuthCtrl = require('../src/controllers/authController');
      const prodApp = express();
      prodApp.use(express.json());
      prodApp.post('/api/auth/firebase-sync', prodAuthMw, prodAuthCtrl.firebaseSync);
      prodApp.post('/api/auth/recovery-requests', prodAuthMw, prodAuthCtrl.submitRecoveryRequest);
      prodApp.get('/api/auth/recovery-requests/me', prodAuthMw, prodAuthCtrl.getMyRecoveryRequest);
      prodApp.get('/api/auth/profile', prodAuthMw, prodAuthCtrl.getProfile);

      // Unverified email is blocked even at middleware level on /recovery-requests
      const unverifiedHttp = await request(prodApp)
        .post('/api/auth/recovery-requests')
        .set('Authorization', 'Bearer fb_unverified_tok')
        .send({ reason: 'Unverified' });
      assert.strictEqual(unverifiedHttp.status, 403);

      // Protected endpoints other than firebase-sync/recovery-requests still return 401 for missing profile
      const profileBlocked = await request(prodApp)
        .get('/api/auth/profile')
        .set('Authorization', 'Bearer fb_orphan_tok');
      assert.strictEqual(profileBlocked.status, 401);

      // Missing profile can inspect firebase-sync -> receives explicit recoveryEligible code
      const syncErrRes = await request(prodApp)
        .post('/api/auth/firebase-sync')
        .set('Authorization', 'Bearer fb_orphan_tok')
        .send({ syncContext: 'login' });
      assert.strictEqual(syncErrRes.status, 403);
      assert.strictEqual(syncErrRes.body.code, 'DELETED_PROFILE_RECOVERY_REQUIRED');
      assert.strictEqual(syncErrRes.body.recoveryEligible, true);

      // Submit recovery request
      const recRes = await request(prodApp)
        .post('/api/auth/recovery-requests')
        .set('Authorization', 'Bearer fb_orphan_tok')
        .send({ name: 'Restored Citizen', phone: '+919900112233', reason: 'Profile cleared during cleanup' });
      assert.strictEqual(recRes.status, 201);
      assert.strictEqual(recRes.body.data.status, 'PENDING');
      assert.strictEqual(recRes.body.data.linkedRecordsSummary.bloodGroup, 'O+');
      assert.strictEqual(recRes.body.data.linkedRecordsSummary.requests, 1);

      // Status endpoint returns PENDING
      const meRes = await request(prodApp)
        .get('/api/auth/recovery-requests/me')
        .set('Authorization', 'Bearer fb_orphan_tok');
      assert.strictEqual(meRes.status, 200);
      assert.strictEqual(meRes.body.data.status, 'PENDING');
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.FIREBASE_AUTH_ENABLED = prevFbAuth;
      process.env.FIREBASE_REQUIRE_EMAIL_VERIFICATION = prevVerify;
      require.cache[firebaseModPath].exports = origFbExport;
      delete require.cache[authSvcPath];
      delete require.cache[authCtrlPath];
      delete require.cache[authMwPath];
    }

    // Non-admin public user is denied from admin recovery endpoints
    const nonAdminLifecycle = await request(app)
      .get('/api/admin/account-lifecycle')
      .set('Authorization', `Bearer ${publicToken}`);
    assert.strictEqual(nonAdminLifecycle.status, 403);

    // Admin inspects lifecycle overview
    const lifeRes = await request(app)
      .get('/api/admin/account-lifecycle')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.strictEqual(lifeRes.status, 200);
    assert.ok(lifeRes.body.data.summary.pendingRecoveryCount >= 1);
    assert.ok(lifeRes.body.data.recoveryRequests.some((r) => r.uid === missingUid && r.status === 'PENDING'));

    // Admin approves restoration under original UID (always canonical public role USER)
    const approveRes = await request(app)
      .post(`/api/admin/recovery-requests/${missingUid}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'APPROVE', note: 'Verified user ownership & linked records' });
    assert.strictEqual(approveRes.status, 200);
    assert.strictEqual(approveRes.body.data.decision, 'APPROVED');
    assert.strictEqual(approveRes.body.data.user.id, missingUid);
    assert.strictEqual(approveRes.body.data.user.role, 'USER');
    assert.strictEqual(approveRes.body.data.user.bloodGroup, 'O+');

    const restoredDoc = await db.collection('users').doc(missingUid).get();
    assert.strictEqual(restoredDoc.exists, true);
    assert.strictEqual(restoredDoc.data().role, 'USER');
    assert.strictEqual(restoredDoc.data().recoveredFromMissingProfile, true);
  });

  it('supports admin rejection of recovery request without restoring the user profile', async () => {
    await db.collection('accountRecoveryRequests').doc('reject_uid_1').set({
      uid: 'reject_uid_1',
      email: 'reject@obms.test',
      emailVerified: true,
      requestedName: 'Reject Candidate',
      status: 'PENDING',
      createdAt: admin.firestore.Timestamp.now(),
      updatedAt: admin.firestore.Timestamp.now()
    });

    const rejRes = await request(app)
      .post('/api/admin/recovery-requests/reject_uid_1/review')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'REJECT', note: 'Insufficient identity verification' });
    assert.strictEqual(rejRes.status, 200);
    assert.strictEqual(rejRes.body.data.decision, 'REJECTED');
    assert.strictEqual(rejRes.body.data.request.reviewNote, 'Insufficient identity verification');

    const userAfter = await db.collection('users').doc('reject_uid_1').get();
    assert.strictEqual(userAfter.exists, false);
  });

  it('enforces explicit confirmation and safeguards on permanent account deletion while preserving history and permitting safe re-registration', async () => {
    const delUid = 'del_staff_v401';
    const delEmail = 'deleted.member@obms.test';
    await seedUser(delUid, {
      name: 'Former Staff',
      email: delEmail,
      role: 'STAFF',
      organizationId: 'org_del_1',
      bloodBankId: 'bank_del_1'
    });
    const now = admin.firestore.Timestamp.now();
    await db.collection('donors').doc(delUid).set({
      donorId: delUid,
      userId: delUid,
      bloodGroup: 'A+',
      totalDonations: 4,
      isActive: true,
      createdAt: now
    });
    await db.collection('donations').doc('don_preserve_1').set({
      donorId: delUid,
      bloodBankId: 'bank_del_1',
      donationStatus: 'COMPLETED',
      unitsCollected: 1,
      createdAt: now
    });
    await db.collection('bloodRequests').doc('req_preserve_1').set({
      requesterId: delUid,
      bloodGroup: 'A+',
      unitsRequired: 1,
      status: 'FULFILLED',
      createdAt: now
    });
    await db.collection('organizationMembers').doc(`org_del_1_${delUid}`).set({
      organizationId: 'org_del_1',
      userId: delUid,
      role: 'STAFF',
      status: 'ACTIVE'
    });

    // Cannot self-delete or delete admin
    const selfDel = await request(app)
      .delete(`/api/admin/users/${adminUid}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ confirmText: 'DELETE', confirmTargetId: adminUid, reason: 'Testing self delete' });
    assert.strictEqual(selfDel.status, 403);

    // Must provide DELETE + matching targetId + reason >= 5 chars
    const badConfirm = await request(app)
      .delete(`/api/admin/users/${delUid}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ confirmText: 'REMOVE', confirmTargetId: delUid, reason: 'Bad confirmation' });
    assert.strictEqual(badConfirm.status, 400);

    // Coordinate permanent deletion with allowReRegistration: true
    const delRes = await request(app)
      .delete(`/api/admin/users/${delUid}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        confirmText: 'DELETE',
        confirmTargetId: delUid,
        reason: 'Requested account closure by user',
        allowReRegistration: true
      });
    assert.strictEqual(delRes.status, 200);
    assert.strictEqual(delRes.body.data.deleted, true);
    assert.strictEqual(delRes.body.data.allowReRegistration, true);
    assert.strictEqual(delRes.body.data.preservedClinicalHistory, true);

    // Verify profile deleted, membership revoked, donor deactivated, medical/request history preserved
    assert.strictEqual((await db.collection('users').doc(delUid).get()).exists, false);
    assert.strictEqual((await db.collection('organizationMembers').doc(`org_del_1_${delUid}`).get()).data().status, 'REVOKED');
    assert.strictEqual((await db.collection('donors').doc(delUid).get()).data().accountDeleted, true);
    assert.strictEqual((await db.collection('donations').doc('don_preserve_1').get()).exists, true);
    assert.strictEqual((await db.collection('bloodRequests').doc('req_preserve_1').get()).exists, true);

    // Safe re-registration with brand-new Firebase UID using same email creates fresh public USER without old STAFF role or old donor data
    const newUid = 'new_fresh_uid_401';
    const reRegUser = await authService.syncFirebaseAuthUser({
      uid: newUid,
      email: delEmail,
      emailVerified: true,
      name: 'Fresh Re-registered User',
      phone: '+919988776655',
      role: 'USER'
    });
    assert.strictEqual(reRegUser.id, newUid);
    assert.strictEqual(reRegUser.role, 'USER');
    assert.strictEqual(reRegUser.bloodBankId, null);
    assert.strictEqual(reRegUser.bloodGroup, null);

    // Verify blocked re-registration when allowReRegistration: false
    const bannedUid = 'del_banned_v401';
    const bannedEmail = 'banned.user@obms.test';
    await seedUser(bannedUid, { name: 'Banned User', email: bannedEmail, role: 'USER' });
    const banDel = await request(app)
      .delete(`/api/admin/users/${bannedUid}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        confirmText: 'DELETE',
        confirmTargetId: bannedUid,
        reason: 'Policy violation permanent ban',
        allowReRegistration: false
      });
    assert.strictEqual(banDel.status, 200);

    await assert.rejects(
      () =>
        authService.syncFirebaseAuthUser({
          uid: 'banned_retry_uid',
          email: bannedEmail,
          emailVerified: true,
          name: 'Retry User',
          role: 'USER'
        }),
      (err) => err.statusCode === 403 && err.code === 'ACCOUNT_DEACTIVATED_OR_DELETED'
    );
  });

  it('reactivating a deactivated user clears deactivation tombstones while preserving admin audit trail', async () => {
    const targetUid = 'deact_react_v401';
    await seedUser(targetUid, { name: 'Reactivate Me', email: 'react@obms.test', role: 'USER' });
    await authService.deactivateUserAccount(targetUid, { reason: 'Temporary hiatus' });

    const deactList = await request(app)
      .get('/api/admin/users?status=DEACTIVATED')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.strictEqual(deactList.status, 200);
    assert.ok(deactList.body.data.some((u) => u.id === targetUid && u.accountStatus === 'DEACTIVATED'));

    const reactRes = await request(app)
      .put(`/api/admin/users/${targetUid}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: true });
    assert.strictEqual(reactRes.status, 200);
    assert.strictEqual(reactRes.body.data.isActive, true);
    assert.strictEqual((await db.collection('deletedAccounts').doc(targetUid).get()).exists, false);
  });

  it('exposes Individual, Hospital, and Blood Bank registration entry points across Landing, Login, Register, and Admin recovery UI', () => {
    const repoRoot = path.resolve(__dirname, '..', '..');
    const indexHtml = fs.readFileSync(path.join(repoRoot, 'Frontend', 'index.html'), 'utf8');
    const loginHtml = fs.readFileSync(path.join(repoRoot, 'Frontend', 'pages', 'login.html'), 'utf8');
    const registerHtml = fs.readFileSync(path.join(repoRoot, 'Frontend', 'pages', 'register.html'), 'utf8');
    const adminHtml = fs.readFileSync(path.join(repoRoot, 'Frontend', 'pages', 'admin.html'), 'utf8');

    for (const html of [indexHtml, loginHtml]) {
      assert.match(html, /type=individual/i);
      assert.match(html, /type=hospital/i);
      assert.match(html, /type=blood_bank/i);
    }
    assert.match(registerHtml, /data-reg-type="individual"/);
    assert.match(registerHtml, /data-reg-type="hospital"/);
    assert.match(registerHtml, /data-reg-type="blood_bank"/);
    assert.match(registerHtml, /id="registerAccountTypeGrid"/);
    assert.match(registerHtml, /id="orgOnboardingRoadmap"/);
    assert.match(loginHtml, /id="missingProfileRecoveryPanel"/);
    assert.match(loginHtml, /id="profileRecoveryForm"/);
    assert.match(adminHtml, /id="adminRecoveryRequestsPanel"/);
    assert.match(adminHtml, /id="adminMissingProfilesPanel"/);
    assert.match(adminHtml, /id="deleteUserModal"/);
  });

  it('aborts permanent deletion safely before Firestore mutation on Auth disable error and reconciles interrupted Auth deletion', async () => {
    const partialUid = 'del_partial_v401';
    await seedUser(partialUid, { name: 'Partial Target', email: 'partial@obms.test', role: 'USER' });

    const firebaseModPath = require.resolve('../src/config/firebase');
    const authSvcPath = require.resolve('../src/services/authService');
    const adminCtrlPath = require.resolve('../src/controllers/adminController');
    const origFbExport = require.cache[firebaseModPath].exports;
    let shouldFailPreDisable = true;
    let shouldFailDeleteUser = true;
    let authUserDisabled = false;
    let authUserDeleted = false;

    try {
      require.cache[firebaseModPath].exports = {
        ...origFbExport,
        hasConfiguredCredentials: () => true,
        auth: {
          getUser: async (uid) =>
            authUserDeleted
              ? null
              : {
                  uid,
                  email: 'partial@obms.test',
                  emailVerified: true,
                  disabled: authUserDisabled,
                  customClaims: {}
                },
          updateUser: async () => {
            if (shouldFailPreDisable) throw new Error('Simulated Firebase outage before commit');
            authUserDisabled = true;
          },
          revokeRefreshTokens: async () => {},
          deleteUser: async () => {
            if (shouldFailDeleteUser) throw new Error('Simulated transient deleteUser timeout');
            authUserDeleted = true;
          }
        }
      };

      delete require.cache[authSvcPath];
      delete require.cache[adminCtrlPath];
      const isolatedAuthSvc = require('../src/services/authService');

      // 1. Pre-commit Auth failure aborts cleanly with 503 BEFORE removing Firestore profile
      await assert.rejects(
        () =>
          isolatedAuthSvc.permanentlyDeleteUserAccount(partialUid, {
            confirmText: 'DELETE',
            confirmTargetId: partialUid,
            reason: 'Testing pre-commit fail-safe',
            actingAdminId: adminUid
          }),
        (err) => err.statusCode === 503 && err.code === 'AUTH_PREDELETE_ABORTED'
      );
      assert.strictEqual((await db.collection('users').doc(partialUid).get()).exists, true);

      // 2. Post-commit deleteUser failure leaves Auth disabled, marks reconciliationRequired: true
      shouldFailPreDisable = false;
      const partialRes = await isolatedAuthSvc.permanentlyDeleteUserAccount(partialUid, {
        confirmText: 'DELETE',
        confirmTargetId: partialUid,
        reason: 'Testing interrupted deleteUser reconciliation',
        actingAdminId: adminUid
      });
      assert.strictEqual(partialRes.deleted, true);
      assert.strictEqual(partialRes.firebaseDisabled, true);
      assert.strictEqual(partialRes.firebaseAuthDeleted, false);
      assert.strictEqual(partialRes.partialFailure, true);
      assert.strictEqual(partialRes.reconciliationRequired, true);
      assert.strictEqual(authUserDisabled, true);

      const tombBefore = (await db.collection('deletedAccounts').doc(partialUid).get()).data();
      assert.strictEqual(tombBefore.reconciliationRequired, true);

      // 3. Reconciling interrupted deletion completes Firebase Auth delete & clears reconciliation flag
      shouldFailDeleteUser = false;
      const recRes = await isolatedAuthSvc.reconcileInterruptedDeletion(partialUid, {
        actingAdminId: adminUid
      });
      assert.strictEqual(recRes.reconciled, true);
      assert.strictEqual(recRes.firebaseAuthDeleted, true);
      assert.strictEqual(authUserDeleted, true);

      const tombAfter = (await db.collection('deletedAccounts').doc(partialUid).get()).data();
      assert.strictEqual(tombAfter.reconciliationRequired, false);
      assert.strictEqual(tombAfter.firebaseAuthDeleted, true);
    } finally {
      require.cache[firebaseModPath].exports = origFbExport;
      delete require.cache[authSvcPath];
      delete require.cache[adminCtrlPath];
    }
  });
});
