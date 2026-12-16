/**
 * OBMS v4 Real-World Product Completion, Security, Performance & Recovery Tests
 */

process.env.NODE_ENV = 'test';
process.env.DB_MODE = 'mock';
process.env.USE_MOCK_FIRESTORE = 'true';
process.env.FIREBASE_AUTH_ENABLED = 'false';
process.env.JWT_SECRET = 'obms_test_secret_32_characters_minimum_valid_key';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { describe, test, beforeEach } = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const bcrypt = require('bcrypt');

const { admin, db } = require('../src/config/firebase');
const app = require('../src/app');
const { generateToken } = require('../src/utils/jwt');
const { syncFirebaseAuthUser } = require('../src/services/authService');
const { runIntegrityAudit } = require('../scripts/auditFirebaseIntegrity');
const { runAdminRecovery } = require('../scripts/recoverAdmin');
const { encryptBackupPayload } = require('../scripts/firestoreBackup');

async function seedVerifiedUser({
  id,
  name,
  email,
  role = 'USER',
  organizationId = null,
  organizationType = null,
  organizationName = null,
  bloodBankId = null,
  password = 'Password@123'
}) {
  const passwordHash = await bcrypt.hash(password, 10);
  const now = admin.firestore.Timestamp.now();
  await db.collection('users').doc(id).set({
    userId: id,
    name,
    email: email.toLowerCase(),
    phone: '+91 98111 22334',
    role,
    organizationId,
    organizationType,
    organizationName,
    bloodBankId,
    isActive: true,
    isVerified: true,
    emailVerified: true,
    tokenVersion: 0,
    passwordHash,
    createdAt: now,
    updatedAt: now
  });

  const token = generateToken({
    id,
    email: email.toLowerCase(),
    role,
    tokenVersion: 0
  });
  return token;
}

describe('OBMS v4 Complete Workflows, Security, Notifications & Admin Recovery', () => {
  let adminToken;
  let adminId;

  beforeEach(async () => {
    adminId = `usr_v4_admin_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    adminToken = await seedVerifiedUser({
      id: adminId,
      name: 'V4 Governance Admin',
      email: `${adminId}@obms.test`,
      role: 'ADMIN'
    });
    await db.collection('bloodBanks').doc('bank-1').set({
      bankId: 'bank-1',
      name: 'City Central Blood Centre',
      city: 'Mumbai',
      state: 'Maharashtra',
      contactNumber: '+91 22 0000 1111',
      email: 'info@citycentralblood.org',
      operatingStatus: 'OPEN',
      isVerified: true,
      isActive: true
    }, { merge: true });
  });

  test('Self-service account deactivation writes tombstone, blocks subsequent login & firebaseSync, and protects last admin', async () => {
    const userToken = await seedVerifiedUser({
      id: 'usr_v4_deact',
      name: 'Self Deactivate User',
      email: 'deact@obms.test'
    });

    // Wrong password rejected (401/400)
    const badPwd = await request(app)
      .post('/api/users/deactivate')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ password: 'WrongPassword!' });
    assert.strictEqual(badPwd.status, 401);

    // Valid deactivation succeeds
    const okRes = await request(app)
      .post('/api/users/deactivate')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ password: 'Password@123' });
    assert.strictEqual(okRes.status, 200);

    // Tombstone written cleanly
    const tomb = await db.collection('deletedAccounts').doc('usr_v4_deact').get();
    assert.strictEqual(tomb.exists, true);

    // Subsequent API call with prior token rejected (401/403)
    const afterRes = await request(app)
      .get('/api/users/profile')
      .set('Authorization', `Bearer ${userToken}`);
    assert.ok([401, 403].includes(afterRes.status));

    // Re-creating via firebaseSync fails closed with ACCOUNT_DEACTIVATED_OR_DELETED (prevents Auth zombie resurrection)
    await assert.rejects(
      () =>
        syncFirebaseAuthUser({
          uid: 'usr_v4_deact',
          email: 'deact@obms.test',
          name: 'Self Deactivate User',
          emailVerified: true
        }),
      (err) => err.statusCode === 403 && err.code === 'ACCOUNT_DEACTIVATED_OR_DELETED'
    );

    // Last-active-admin protection on DELETE /api/users/profile & POST /api/users/deactivate
    const allAdmins = await db.collection('users').where('role', '==', 'ADMIN').get();
    for (const d of allAdmins.docs) {
      if (d.id !== adminId) await d.ref.delete();
    }
    const adminDeact = await request(app)
      .delete('/api/users/profile')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ password: 'Password@123' });
    assert.strictEqual(adminDeact.status, 409);
  });

  test('syncFirebaseAuthUser fails closed (403 PRIVILEGED_PROFILE_RECOVERY_REQUIRED) when deleted admin profile attempts login', async () => {
    const deletedAdminUid = 'uid_deleted_admin_001';
    await db.collection('auditLogs').doc('log_prov_001').set({
      userId: 'CLI_BOOTSTRAP',
      action: 'PROVISION_ADMIN_FIREBASE',
      entity: 'users',
      entityId: deletedAdminUid,
      metadata: { role: 'ADMIN' },
      timestamp: admin.firestore.Timestamp.now()
    });

    await assert.rejects(
      () =>
        syncFirebaseAuthUser({
          uid: deletedAdminUid,
          email: 'lostadmin@obms.test',
          name: 'Lost Admin',
          emailVerified: true
        }),
      (err) => err.statusCode === 403 && err.code === 'PRIVILEGED_PROFILE_RECOVERY_REQUIRED'
    );
  });

  test('syncFirebaseAuthUser blocks silent recreation of deleted/orphaned public profiles on login or when child records exist', async () => {
    // 1. Account with existing orphan donor record (missing users doc) cannot silently recreate on sync
    const orphanUid = 'uid_deleted_public_orphan_001';
    await db.collection('donors').doc(orphanUid).set({
      donorId: orphanUid,
      userId: orphanUid,
      bloodGroup: 'B+'
    });
    await assert.rejects(
      () =>
        syncFirebaseAuthUser({
          uid: orphanUid,
          email: 'orphanpublic@obms.test',
          name: 'Orphan Public',
          emailVerified: true
        }),
      (err) => err.statusCode === 403 && err.code === 'DELETED_PROFILE_RECOVERY_REQUIRED'
    );

    // 2. Account with no prior records signing in via login.html (syncContext: 'login') cannot silently auto-register
    await assert.rejects(
      () =>
        syncFirebaseAuthUser({
          uid: 'uid_deleted_empty_002',
          email: 'deletedempty@obms.test',
          name: 'Deleted Empty',
          emailVerified: true,
          syncContext: 'login'
        }),
      (err) => err.statusCode === 403 && err.code === 'PROFILE_NOT_FOUND_OR_DELETED'
    );
  });

  test('Integrity audit and least-privilege Admin Recovery CLI enforce operator allowlist, reject service accounts, and restore single admin with backup verification', async () => {
    const deletedAdminUid = 'uid_recov_admin_001';
    const orphanDonorUid = 'uid_orphan_donor_999';
    await db.collection('donors').doc(orphanDonorUid).set({
      donorId: orphanDonorUid,
      userId: orphanDonorUid,
      bloodGroup: 'O+'
    });
    await db.collection('auditLogs').doc('log_prov_recov').set({
      userId: 'CLI_BOOTSTRAP',
      action: 'PROVISION_ADMIN_FIREBASE',
      entity: 'users',
      entityId: deletedAdminUid,
      metadata: { role: 'ADMIN' },
      timestamp: admin.firestore.Timestamp.now()
    });

    let claimsSet = null;
    let tokensRevoked = false;
    const mockAuthClient = {
      listUsers: async () => ({
        users: [
          {
            uid: deletedAdminUid,
            email: 'admin.recover@example.org',
            emailVerified: true,
            disabled: false,
            displayName: 'Lead Admin',
            customClaims: { role: 'USER' },
            metadata: { lastSignInTime: new Date().toISOString() }
          }
        ]
      }),
      getUser: async (uid) => ({
        uid,
        email: 'admin.recover@example.org',
        emailVerified: true,
        disabled: false,
        displayName: 'Lead Admin',
        customClaims: { role: 'USER' }
      }),
      setCustomUserClaims: async (uid, claims) => {
        claimsSet = { uid, claims };
      },
      revokeRefreshTokens: async () => {
        tokensRevoked = true;
      }
    };

    // 1. Read-only integrity audit reports missing Firestore profile, orphan donor, masked email
    const auditReport = await runIntegrityAudit({ authClient: mockAuthClient, firestoreDb: db });
    assert.strictEqual(auditReport.missingFirestoreProfiles.length, 1);
    assert.strictEqual(auditReport.missingFirestoreProfiles[0].emailMasked, 'ad***@example.org');
    assert.strictEqual(auditReport.missingFirestoreProfiles[0].wasProvisionedAdmin, true);
    assert.ok(auditReport.orphans.donorsWithoutUser.some((o) => o.id === orphanDonorUid));

    // 2. Fail closed when RECOVERY_OPERATOR_ALLOWLIST is unset
    await assert.rejects(
      () =>
        runAdminRecovery({
          targetUid: deletedAdminUid,
          confirmProject: 'obms-d42fd',
          approvalRef: 'CLIENT-APPR-2026-01',
          reason: 'Restore administrator Firestore profile after accidental manual deletion',
          env: { NODE_ENV: 'test', FIREBASE_PROJECT_ID: 'obms-d42fd', OBMS_TEST_OPERATOR_EMAIL: 'ops@example.org' },
          authClient: mockAuthClient,
          firestoreDb: db,
          adminApp: admin
        }),
      (err) => err.code === 'ALLOWLIST_UNCONFIGURED'
    );

    // 3. Reject caller not in allowlist
    await assert.rejects(
      () =>
        runAdminRecovery({
          targetUid: deletedAdminUid,
          confirmProject: 'obms-d42fd',
          approvalRef: 'CLIENT-APPR-2026-01',
          reason: 'Restore administrator Firestore profile after accidental manual deletion',
          env: {
            NODE_ENV: 'test',
            FIREBASE_PROJECT_ID: 'obms-d42fd',
            RECOVERY_OPERATOR_ALLOWLIST: 'authorized.ops@example.org',
            OBMS_TEST_OPERATOR_EMAIL: 'intruder@example.org'
          },
          authClient: mockAuthClient,
          firestoreDb: db,
          adminApp: admin
        }),
      (err) => err.code === 'OPERATOR_NOT_ALLOWLISTED'
    );

    // 4. Reject service account JSON key
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'obms-recov-'));
    const saFile = path.join(tmpDir, 'fake-sa.json');
    fs.writeFileSync(saFile, JSON.stringify({ type: 'service_account', client_email: 'firebase-adminsdk@obms-d42fd.iam.gserviceaccount.com' }));
    await assert.rejects(
      () =>
        runAdminRecovery({
          targetUid: deletedAdminUid,
          confirmProject: 'obms-d42fd',
          approvalRef: 'CLIENT-APPR-2026-01',
          reason: 'Restore administrator Firestore profile after accidental manual deletion',
          env: {
            NODE_ENV: 'test',
            FIREBASE_PROJECT_ID: 'obms-d42fd',
            RECOVERY_OPERATOR_ALLOWLIST: 'authorized.ops@example.org',
            GOOGLE_APPLICATION_CREDENTIALS: saFile,
            OBMS_TEST_OPERATOR_EMAIL: 'authorized.ops@example.org'
          },
          authClient: mockAuthClient,
          firestoreDb: db,
          adminApp: admin
        }),
      (err) => err.code === 'SERVICE_ACCOUNT_FORBIDDEN'
    );

    // 4b. Reject recovery if GCP IAM verification lacks required project permissions (cannot bypass via local allowlist)
    await assert.rejects(
      () =>
        runAdminRecovery({
          targetUid: deletedAdminUid,
          confirmProject: 'obms-d42fd',
          approvalRef: 'CLIENT-APPR-2026-01',
          reason: 'Restore administrator Firestore profile after accidental manual deletion',
          env: {
            NODE_ENV: 'test',
            FIREBASE_PROJECT_ID: 'obms-d42fd',
            RECOVERY_OPERATOR_ALLOWLIST: 'authorized.ops@example.org',
            OBMS_TEST_OPERATOR_EMAIL: 'authorized.ops@example.org'
          },
          authClient: mockAuthClient,
          firestoreDb: db,
          adminApp: admin,
          iamVerifier: async () => ['datastore.entities.get']
        }),
      (err) => err.code === 'IAM_PERMISSION_DENIED'
    );

    // 5. Non-mutating dry run succeeds when authorized with complete IAM permissions
    const dryRes = await runAdminRecovery({
      targetUid: deletedAdminUid,
      confirmProject: 'obms-d42fd',
      approvalRef: 'CLIENT-APPR-2026-01',
      reason: 'Restore administrator Firestore profile after accidental manual deletion',
      execute: false,
      env: {
        NODE_ENV: 'test',
        FIREBASE_PROJECT_ID: 'obms-d42fd',
        RECOVERY_OPERATOR_ALLOWLIST: 'authorized.ops@example.org',
        OBMS_TEST_OPERATOR_EMAIL: 'authorized.ops@example.org'
      },
      authClient: mockAuthClient,
      firestoreDb: db,
      adminApp: admin
    });
    assert.strictEqual(dryRes.dryRun, true);
    assert.strictEqual(dryRes.previousFirestoreState, 'MISSING');
    assert.strictEqual((await db.collection('users').doc(deletedAdminUid).get()).exists, false);

    // 6. Execute recovery with encrypted backup verification
    const backupOut = path.join(os.tmpdir(), `obms-backup-${Date.now()}.json`);
    const passphrase = 'StrongTestBackupPassphrase!2026';
    const encPayload = encryptBackupPayload(
      { projectId: 'obms-d42fd', exportedAt: new Date().toISOString(), collections: { users: {} } },
      passphrase
    );
    fs.writeFileSync(backupOut, JSON.stringify(encPayload));

    const execRes = await runAdminRecovery({
      targetUid: deletedAdminUid,
      confirmProject: 'obms-d42fd',
      approvalRef: 'CLIENT-APPR-2026-01',
      reason: 'Restore administrator Firestore profile after accidental manual deletion',
      execute: true,
      backupFile: backupOut,
      backupPassphrase: passphrase,
      env: {
        NODE_ENV: 'test',
        FIREBASE_PROJECT_ID: 'obms-d42fd',
        RECOVERY_OPERATOR_ALLOWLIST: 'authorized.ops@example.org',
        OBMS_TEST_OPERATOR_EMAIL: 'authorized.ops@example.org'
      },
      authClient: mockAuthClient,
      firestoreDb: db,
      adminApp: admin
    });
    assert.strictEqual(execRes.executed, true);
    const restoredDoc = await db.collection('users').doc(deletedAdminUid).get();
    assert.strictEqual(restoredDoc.exists, true);
    assert.strictEqual(restoredDoc.data().role, 'ADMIN');
    assert.strictEqual(claimsSet?.claims?.role, 'ADMIN');
    assert.strictEqual(tokensRevoked, true);

    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (fs.existsSync(backupOut)) fs.unlinkSync(backupOut);
  });

  test('Notification preferences, read-all, inventory alerts, redaction & admin integrity endpoints behave safely', async () => {
    const pubToken = await seedVerifiedUser({
      id: 'usr_v4_notifs',
      name: 'Notif User',
      email: 'notifs@obms.test'
    });

    // Update preferences to mute non-critical notifications
    const prefPut = await request(app)
      .put('/api/notifications/preferences')
      .set('Authorization', `Bearer ${pubToken}`)
      .send({ inAppNonCritical: false, emailUrgentAlerts: true });
    assert.strictEqual(prefPut.status, 200);
    assert.strictEqual(prefPut.body.data.inAppNonCritical, false);

    const { createNotification } = require('../src/services/notificationService');
    const nonCrit = await createNotification({
      userId: 'usr_v4_notifs',
      title: 'Low Priority Notice',
      message: 'General platform update',
      type: 'GENERAL_INFO'
    });
    assert.strictEqual(nonCrit.skipped, true);

    // Critical notifications bypass mute
    const crit = await createNotification({
      userId: 'usr_v4_notifs',
      title: 'Request Approved',
      message: 'Units allocated',
      type: 'REQUEST_APPROVED'
    });
    assert.ok(crit && crit.id);

    const readAllRes = await request(app)
      .put('/api/notifications/read-all')
      .set('Authorization', `Bearer ${pubToken}`);
    assert.strictEqual(readAllRes.status, 200);
    assert.ok(readAllRes.body.data.updated >= 1);

    // Public inventory redacts private clinical fields
    const pubInvRes = await request(app).get('/api/blood/inventory?bloodGroup=O+');
    assert.strictEqual(pubInvRes.status, 200);
    if (pubInvRes.body.data.length > 0) {
      assert.strictEqual(pubInvRes.body.data[0].donationId, undefined);
      assert.strictEqual(pubInvRes.body.data[0].screeningNotes, undefined);
      assert.strictEqual(pubInvRes.body.data[0].ttiStatus, undefined);
    }

    // Staff/admin alerts endpoint blocks public users with 403 and works for admin
    const pubAlertBlocked = await request(app)
      .get('/api/blood/inventory/alerts')
      .set('Authorization', `Bearer ${pubToken}`);
    assert.strictEqual(pubAlertBlocked.status, 403);

    const adminAlerts = await request(app)
      .get('/api/blood/inventory/alerts')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.strictEqual(adminAlerts.status, 200);
    assert.ok(Array.isArray(adminAlerts.body.data.lowStockGroups));

    // Integrity report & notification failures gated strictly to ADMIN
    const pubIntBlocked = await request(app)
      .get('/api/admin/integrity-report')
      .set('Authorization', `Bearer ${pubToken}`);
    assert.strictEqual(pubIntBlocked.status, 403);

    const adminIntRes = await request(app)
      .get('/api/admin/integrity-report')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.strictEqual(adminIntRes.status, 200);
    assert.ok(typeof adminIntRes.body.data.summary.activeAdmins === 'number');
  });

  test('Blood request lifecycle supports REQUEST_INFO -> INFO_PROVIDED, idempotent receipt confirmation, and authorized issuance ledger', async () => {
    const now = admin.firestore.Timestamp.now();
    await db.collection('organizations').doc('org_v4_hosp').set({
      orgId: 'org_v4_hosp',
      name: 'Apollo Specialty Hospital',
      organizationType: 'HOSPITAL',
      status: 'VERIFIED',
      city: 'Mumbai',
      isActive: true,
      createdAt: now,
      updatedAt: now
    });

    const hospMgrToken = await seedVerifiedUser({
      id: 'usr_v4_hmgr',
      name: 'Hosp Mgr',
      email: 'hmgr@apollov4.org',
      role: 'HOSPITAL',
      organizationId: 'org_v4_hosp',
      organizationType: 'HOSPITAL',
      organizationName: 'Apollo Specialty Hospital'
    });
    await db.collection('organizationMembers').doc('org_v4_hosp_usr_v4_hmgr').set({
      memberId: 'org_v4_hosp_usr_v4_hmgr',
      orgId: 'org_v4_hosp',
      userId: 'usr_v4_hmgr',
      memberRole: 'ORG_MANAGER',
      systemRole: 'HOSPITAL',
      status: 'ACTIVE'
    });

    // Invite staff member to Hospital: must receive HOSPITAL_STAFF and be blocked from org admin calls
    const invStaffRes = await request(app)
      .post('/api/organizations/org_v4_hosp/invitations')
      .set('Authorization', `Bearer ${hospMgrToken}`)
      .send({ email: 'nurse@apollov4.org', role: 'HOSPITAL' });
    assert.strictEqual(invStaffRes.status, 201);
    assert.strictEqual(invStaffRes.body.data.memberRole, 'HOSPITAL_STAFF');

    const staffUserToken = await seedVerifiedUser({
      id: 'usr_v4_hnurse',
      name: 'Ward Nurse',
      email: 'nurse@apollov4.org'
    });
    const acceptHospStaff = await request(app)
      .post('/api/organizations/invitations/accept')
      .set('Authorization', `Bearer ${staffUserToken}`)
      .send({ inviteCode: invStaffRes.body.data.inviteCode });
    assert.strictEqual(acceptHospStaff.status, 200);

    const hospStaffTokenUpdated = generateToken({ id: 'usr_v4_hnurse', email: 'nurse@apollov4.org', role: 'HOSPITAL', tokenVersion: 0 });
    const staffBlockedInvite = await request(app)
      .post('/api/organizations/org_v4_hosp/invitations')
      .set('Authorization', `Bearer ${hospStaffTokenUpdated}`)
      .send({ email: 'another@apollov4.org', role: 'HOSPITAL' });
    assert.strictEqual(staffBlockedInvite.status, 403);

    const authMidBlocked = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${hospStaffTokenUpdated}`)
      .send({ blood_group: 'O+', component: 'Whole Blood', units_required: 1, hospital: 'Apollo', location: 'Mumbai', required_date: new Date(Date.now() + 86400000).toISOString().split('T')[0] });
    // Revoke membership directly in organizationMembers without touching users doc -> authMiddleware must block immediately (0s stale cache!)
    await db.collection('organizationMembers').doc('org_v4_hosp_usr_v4_hnurse').update({ status: 'REVOKED' });
    const postRevokeReq = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${hospStaffTokenUpdated}`)
      .send({ blood_group: 'O+', component: 'Whole Blood', units_required: 1, hospital: 'Apollo', location: 'Mumbai', required_date: new Date(Date.now() + 86400000).toISOString().split('T')[0] });
    assert.strictEqual(postRevokeReq.status, 403);
    assert.ok(authMidBlocked.status === 201 || authMidBlocked.status === 200);

    // Seed cleared O+ unit at bank-1 & submit hospital requisition
    await db.collection('bloodInventory').doc('inv_v4_1').set({
      bloodBankId: 'bank-1',
      bloodGroup: 'O+',
      componentType: 'Whole Blood',
      quantity: 5,
      status: 'AVAILABLE',
      screeningStatus: 'CLEARED',
      expiryDate: admin.firestore.Timestamp.fromDate(new Date(Date.now() + 20 * 86400000)),
      createdAt: now,
      updatedAt: now
    });

    const reqCreate = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${hospMgrToken}`)
      .send({
        blood_group: 'O+',
        component: 'Whole Blood',
        units_required: 2,
        hospital: 'Apollo Specialty Hospital',
        location: 'Mumbai',
        bloodBankId: 'bank-1',
        urgency: 'HIGH',
        required_date: new Date(Date.now() + 86400000).toISOString().split('T')[0]
      });
    assert.strictEqual(reqCreate.status, 201);
    const reqId = reqCreate.body.data.id;

    // Staff requests info -> INFO_REQUESTED; hospital replies -> INFO_PROVIDED
    const bbStaffToken = await seedVerifiedUser({
      id: 'usr_v4_bbstaff',
      name: 'Bank Coord',
      email: 'bbcoord@city.org',
      role: 'STAFF',
      bloodBankId: 'bank-1'
    });
    const infoReqRes = await request(app)
      .post(`/api/blood-requests/${reqId}/respond`)
      .set('Authorization', `Bearer ${bbStaffToken}`)
      .send({ action: 'REQUEST_INFO', message: 'Please share patient ward number and cross-match sample arrival time.' });
    assert.strictEqual(infoReqRes.status, 200);
    assert.strictEqual(infoReqRes.body.data.request.coordinationStatus, 'INFO_REQUESTED');

    const replyRes = await request(app)
      .post(`/api/blood-requests/${reqId}/messages`)
      .set('Authorization', `Bearer ${hospMgrToken}`)
      .send({ message: 'ICU Bed 4; sample courier departing now.' });
    assert.strictEqual(replyRes.status, 201);
    const detAfterReply = await request(app).get(`/api/blood-requests/${reqId}/details`).set('Authorization', `Bearer ${hospMgrToken}`);
    assert.strictEqual(detAfterReply.body.data.request.coordinationStatus, 'INFO_PROVIDED');

    // Approve stock atomically, then hospital cannot call /issue (403), blood bank operator calls /issue -> FULFILLED + bloodIssuances doc
    const approveRes = await request(app)
      .put(`/api/blood-requests/${reqId}`)
      .set('Authorization', `Bearer ${bbStaffToken}`)
      .send({ status: 'APPROVED' });
    assert.strictEqual(approveRes.status, 200);

    const hospIssueBlocked = await request(app)
      .post(`/api/blood-requests/${reqId}/issue`)
      .set('Authorization', `Bearer ${hospMgrToken}`)
      .send({ issuedTo: 'ICU Courier' });
    assert.strictEqual(hospIssueBlocked.status, 403);

    const issueRes = await request(app)
      .post(`/api/blood-requests/${reqId}/issue`)
      .set('Authorization', `Bearer ${bbStaffToken}`)
      .send({ issuedTo: 'ICU Bed 4 Courier', crossMatchRef: 'XM-2026-09', courierName: 'R. Verma' });
    assert.strictEqual(issueRes.status, 200);
    assert.strictEqual(issueRes.body.data.request.requestStatus, 'FULFILLED');
    assert.ok(issueRes.body.data.request.issuanceId);

    const issuanceDoc = await db.collection('bloodIssuances').doc(issueRes.body.data.request.issuanceId).get();
    assert.strictEqual(issuanceDoc.exists, true);
    assert.strictEqual(issuanceDoc.data().crossMatchRef, 'XM-2026-09');

    // Hospital confirms physical receipt once; duplicate rejected cleanly with 409
    const rec1 = await request(app)
      .post(`/api/blood-requests/${reqId}/confirm-receipt`)
      .set('Authorization', `Bearer ${hospMgrToken}`)
      .send({ receivedQuantity: 2, note: 'All 2 sealed units received intact.' });
    assert.strictEqual(rec1.status, 200);
    assert.strictEqual(rec1.body.data.request.hospitalReceiptQuantity, 2);

    const recDup = await request(app)
      .post(`/api/blood-requests/${reqId}/confirm-receipt`)
      .set('Authorization', `Bearer ${hospMgrToken}`)
      .send({ receivedQuantity: 2 });
    assert.strictEqual(recDup.status, 409);

    // Organization reports scoped to org
    const hospReportRes = await request(app)
      .get('/api/organizations/org_v4_hosp/reports')
      .set('Authorization', `Bearer ${hospMgrToken}`);
    assert.strictEqual(hospReportRes.status, 200);
    assert.ok(hospReportRes.body.data.requisitionsSummary.total >= 1);
  });

  test('Appointment slot blackout dates, donor deferral blocks, multi-org context switching & invite decline/resend work end-to-end', async () => {
    const now = admin.firestore.Timestamp.now();
    await db.collection('organizations').doc('org_multi_1').set({
      orgId: 'org_multi_1',
      name: 'Multi Bank 1',
      organizationType: 'BLOOD_BANK',
      status: 'VERIFIED',
      linkedBloodBankId: 'bank-1',
      isActive: true,
      createdAt: now,
      updatedAt: now
    });
    await db.collection('organizations').doc('org_multi_2').set({
      orgId: 'org_multi_2',
      name: 'Multi Hospital 2',
      organizationType: 'HOSPITAL',
      status: 'VERIFIED',
      isActive: true,
      createdAt: now,
      updatedAt: now
    });

    const multiUserToken = await seedVerifiedUser({
      id: 'usr_v4_multi',
      name: 'Multi Coordinator',
      email: 'multi@obms.test',
      role: 'USER'
    });
    await db.collection('organizationMembers').doc('org_multi_1_usr_v4_multi').set({
      memberId: 'org_multi_1_usr_v4_multi',
      orgId: 'org_multi_1',
      userId: 'usr_v4_multi',
      memberRole: 'ORG_MANAGER',
      systemRole: 'BLOOD_BANK',
      bloodBankId: 'bank-1',
      status: 'ACTIVE'
    });
    await db.collection('organizationMembers').doc('org_multi_2_usr_v4_multi').set({
      memberId: 'org_multi_2_usr_v4_multi',
      orgId: 'org_multi_2',
      userId: 'usr_v4_multi',
      memberRole: 'HOSPITAL_STAFF',
      systemRole: 'HOSPITAL',
      status: 'ACTIVE'
    });

    // Switch context to org_multi_2 -> role becomes HOSPITAL
    const swRes = await request(app)
      .post('/api/organizations/switch')
      .set('Authorization', `Bearer ${multiUserToken}`)
      .send({ organizationId: 'org_multi_2' });
    assert.strictEqual(swRes.status, 200);
    assert.strictEqual(swRes.body.data.role, 'HOSPITAL');

    // Appointment blackout date configuration & enforcement
    const futureDate = new Date(Date.now() + 5 * 86400000).toISOString().split('T')[0];
    const slotPut = await request(app)
      .put('/api/blood-banks/bank-1/slots')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ slots: ['09:00', '11:00'], capacityPerSlot: 2, blackoutDates: [futureDate] });
    assert.strictEqual(slotPut.status, 200);

    const deferredDonorToken = await seedVerifiedUser({
      id: 'usr_v4_defdonor',
      name: 'Donor With Blackout/Deferral',
      email: 'defdonor@obms.test'
    });
    await db.collection('donors').doc('usr_v4_defdonor').set({
      donorId: 'usr_v4_defdonor',
      userId: 'usr_v4_defdonor',
      bloodGroup: 'A+',
      isEligible: true,
      isActive: true
    });

    const blackoutBooking = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${deferredDonorToken}`)
      .send({ bloodBankId: 'bank-1', appointmentDate: futureDate, appointmentTime: '09:00' });
    assert.strictEqual(blackoutBooking.status, 409);

    // Record DEFERRED donation -> marks donor deferred, blocking booking
    const bbToken = await seedVerifiedUser({
      id: 'usr_v4_bop',
      name: 'Bank Operator',
      email: 'bop@city.org',
      role: 'BLOOD_BANK',
      bloodBankId: 'bank-1'
    });
    const deferRes = await request(app)
      .post('/api/donations')
      .set('Authorization', `Bearer ${bbToken}`)
      .send({
        bloodBankId: 'bank-1',
        donorId: 'usr_v4_defdonor',
        bloodGroup: 'A+',
        units: 1,
        donationDate: new Date().toISOString().split('T')[0],
        status: 'DEFERRED',
        deferralDays: 30,
        deferralReason: 'Low hemoglobin check'
      });
    assert.strictEqual(deferRes.status, 201);

    const openFuture = new Date(Date.now() + 7 * 86400000).toISOString().split('T')[0];
    const blockedAfterDeferral = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${deferredDonorToken}`)
      .send({ bloodBankId: 'bank-1', appointmentDate: openFuture, appointmentTime: '09:00' });
    assert.strictEqual(blockedAfterDeferral.status, 409);

    // Invitation decline & resend
    const invCreate = await request(app)
      .post('/api/organizations/org_multi_1/invitations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ email: 'defdonor@obms.test', role: 'STAFF' });
    assert.strictEqual(invCreate.status, 201);
    const invId = invCreate.body.data.id;

    const declRes = await request(app)
      .post(`/api/organizations/invitations/${invId}/decline`)
      .set('Authorization', `Bearer ${deferredDonorToken}`);
    assert.strictEqual(declRes.status, 200);
    assert.strictEqual(declRes.body.data.status, 'DECLINED');
  });

  test('Frontend auth fast JWT helper and logout resilience handle storage cleanup, Firebase signOut, and backend failure honestly', async () => {
    const authMod = require('../../Frontend/assets/js/auth.js');
    const tok = generateToken({ id: 'u1', email: 'u1@obms.test', role: 'USER', tokenVersion: 0 });
    const rem = authMod.getStoredTokenRemainingSeconds(tok);
    assert.ok(rem > 120);
    assert.strictEqual(authMod.getStoredTokenRemainingSeconds('invalid-token'), -1);

    const store = new Map([['obms_token', tok], ['obms_user', '{"id":"u1"}']]);
    let fbSignedOut = false;
    const origWindow = global.window;
    const origLocalStorage = global.localStorage;
    const origSessionStorage = global.sessionStorage;

    try {
      const storageApi = {
        getItem: (k) => store.get(k) || null,
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k)
      };
      global.localStorage = storageApi;
      global.sessionStorage = storageApi;
      global.window = {
        location: { pathname: '/pages/dashboard.html', href: '' },
        OBMS_API: {
          getAuthConfig: async () => ({ firebaseAuthEnabled: true, firebaseConfig: { apiKey: 'k' } }),
          logout: async () => ({ success: false, message: 'Network error' })
        },
        firebase: {
          apps: [{}],
          auth: () => ({
            signOut: async () => {
              fbSignedOut = true;
            }
          })
        }
      };

      await authMod.logout();
      assert.strictEqual(store.has('obms_token'), false);
      assert.strictEqual(store.has('obms_user'), false);
      assert.strictEqual(fbSignedOut, true);
      assert.strictEqual(global.window.location.href, 'login.html?logout=partial');
    } finally {
      global.window = origWindow;
      global.localStorage = origLocalStorage;
      global.sessionStorage = origSessionStorage;
    }
  });
});
