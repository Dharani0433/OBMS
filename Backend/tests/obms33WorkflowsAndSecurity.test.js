/**
 * OBMS 3.3 Comprehensive Workflows, Organization Onboarding, Request Coordination,
 * Appointment Scheduling, Hospital Scoping, Audit Redaction & Migration Dry-Run Tests.
 */

process.env.NODE_ENV = 'test';
process.env.DB_MODE = 'mock';
process.env.USE_MOCK_FIRESTORE = 'true';
process.env.FIREBASE_AUTH_ENABLED = 'false';
process.env.JWT_SECRET = 'obms_test_secret_32_characters_minimum_valid_key';

const { describe, test, beforeEach } = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const bcrypt = require('bcrypt');
const { admin, db } = require('../src/config/firebase');
const app = require('../src/app');
const { runDryRun } = require('../scripts/migrateV33DryRun');

async function seedVerifiedUser({ id, name, email, role = 'USER', organizationId = null, organizationType = null, organizationName = null, bloodBankId = null }) {
  const passwordHash = await bcrypt.hash('Pass@1234', 10);
  const now = admin.firestore.Timestamp.now();
  await db.collection('users').doc(id).set({
    userId: id,
    name,
    email,
    phone: '+91 98000 00001',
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

  const loginRes = await request(app).post('/api/auth/login').send({ email, password: 'Pass@1234' });
  assert.strictEqual(loginRes.status, 200);
  return loginRes.body.data.token;
}

describe('OBMS 3.3 Organization Onboarding, Coordination, Hospital & Governance Workflows', () => {
  let adminToken;

  beforeEach(async () => {
    const uid = `usr_v33_admin_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    adminToken = await seedVerifiedUser({
      id: uid,
      name: 'V33 Admin',
      email: `${uid}@obms.test`,
      role: 'ADMIN'
    });
  });

  test('Organization onboarding enforces independent admin review, blocks synthetic fixtures, and activates manager cleanly', async () => {
    const applicantToken = await seedVerifiedUser({
      id: 'usr_org_applicant',
      name: 'Dr. Meera Kulkarni',
      email: 'meera@sahyadri.org',
      role: 'USER'
    });

    // 1. Public user applies for BLOOD_BANK onboarding -> must NOT gain privileged role automatically
    const applyRes = await request(app)
      .post('/api/organizations/apply')
      .set('Authorization', `Bearer ${applicantToken}`)
      .send({
        name: 'Sahyadri Blood Centre',
        organizationType: 'BLOOD_BANK',
        officialEmail: 'centre@sahyadri.org',
        phone: '+91 20 2500 9000',
        city: 'Pune',
        state: 'Maharashtra',
        operatingHours: '24 Hours',
        licenseNumber: 'MH-SBTC-2026-881',
        registrationAuthority: 'SBTC Maharashtra'
      });
    assert.strictEqual(applyRes.status, 201);
    assert.strictEqual(applyRes.body.data.status, 'PENDING_VERIFICATION');
    const orgId = applyRes.body.data.id;

    // Applicant STILL cannot access staff/inventory write endpoints before admin verification
    const prematureInv = await request(app)
      .post('/api/blood/inventory')
      .set('Authorization', `Bearer ${applicantToken}`)
      .send({ bloodBankId: 'bank-1', bloodGroup: 'O+', componentType: 'Whole Blood', quantity: 5 });
    assert.strictEqual(prematureInv.status, 403);

    // 2. Synthetic / test org application is stored as fixture but strictly blocked from VERIFY promotion
    const testApplicantToken = await seedVerifiedUser({
      id: 'usr_test_org_app',
      name: 'Test Org Applicant',
      email: 'testorg@obms.test',
      role: 'USER'
    });
    const testApplyRes = await request(app)
      .post('/api/organizations/apply')
      .set('Authorization', `Bearer ${testApplicantToken}`)
      .send({
        name: 'Test Blood Bank Fixture',
        organizationType: 'BLOOD_BANK',
        officialEmail: 'fixture@test.org',
        phone: '9800000000',
        city: 'Pune',
        operatingHours: '24 Hours',
        licenseNumber: 'TEST_LIC_001'
      });
    assert.strictEqual(testApplyRes.status, 201);
    const verifyTestBlocked = await request(app)
      .put(`/api/organizations/${testApplyRes.body.data.id}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'VERIFY', note: 'Attempting fixture promotion' });
    assert.strictEqual(verifyTestBlocked.status, 400);

    // 3. Admin requests correction -> Applicant edits & resubmits -> Admin verifies
    const corrRes = await request(app)
      .put(`/api/organizations/${orgId}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'REQUEST_CORRECTION', note: 'Confirm 24/7 landline extension.' });
    assert.strictEqual(corrRes.status, 200);
    assert.strictEqual(corrRes.body.data.status, 'CORRECTION_REQUESTED');

    const resubRes = await request(app)
      .put(`/api/organizations/${orgId}/resubmit`)
      .set('Authorization', `Bearer ${applicantToken}`)
      .send({ phone: '+91 20 2500 9001', resubmissionNote: 'Updated emergency desk line.' });
    assert.strictEqual(resubRes.status, 200);
    assert.strictEqual(resubRes.body.data.status, 'PENDING_VERIFICATION');

    const verifyRes = await request(app)
      .put(`/api/organizations/${orgId}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'VERIFY', note: 'License verified against SBTC registry.' });
    assert.strictEqual(verifyRes.status, 200);
    assert.strictEqual(verifyRes.body.data.status, 'VERIFIED');
    assert.ok(verifyRes.body.data.linkedBloodBankId, 'Expected linked operational bloodBankId');

    // Re-authenticate applicant -> now activated as BLOOD_BANK manager scoped to linked bank!
    const managerToken = (await request(app).post('/api/auth/login').send({ email: 'meera@sahyadri.org', password: 'Pass@1234' })).body.data.token;
    const managerProfile = await request(app).get('/api/users/profile').set('Authorization', `Bearer ${managerToken}`);
    assert.strictEqual(managerProfile.body.data.role, 'BLOOD_BANK');
    assert.strictEqual(managerProfile.body.data.organizationId, orgId);
    assert.strictEqual(managerProfile.body.data.bloodBankId, verifyRes.body.data.linkedBloodBankId);
  });

  test('Organization invitations enforce email match, expiry, revocation, and prevent cross-org IDOR & admin escalation', async () => {
    const now = admin.firestore.Timestamp.now();
    await db.collection('organizations').doc('org_bank_a').set({
      orgId: 'org_bank_a',
      name: 'Bank Alpha',
      organizationType: 'BLOOD_BANK',
      status: 'VERIFIED',
      linkedBloodBankId: 'bank-1',
      city: 'Mumbai',
      isActive: true,
      createdAt: now,
      updatedAt: now
    });
    await db.collection('organizations').doc('org_bank_b').set({
      orgId: 'org_bank_b',
      name: 'Bank Beta',
      organizationType: 'BLOOD_BANK',
      status: 'VERIFIED',
      linkedBloodBankId: 'bank-2',
      city: 'Delhi',
      isActive: true,
      createdAt: now,
      updatedAt: now
    });

    const mgrAToken = await seedVerifiedUser({
      id: 'usr_mgr_a',
      name: 'Manager Alpha',
      email: 'mgra@banka.org',
      role: 'BLOOD_BANK',
      organizationId: 'org_bank_a',
      organizationType: 'BLOOD_BANK',
      organizationName: 'Bank Alpha',
      bloodBankId: 'bank-1'
    });
    await db.collection('organizationMembers').doc('org_bank_a_usr_mgr_a').set({
      memberId: 'org_bank_a_usr_mgr_a',
      orgId: 'org_bank_a',
      userId: 'usr_mgr_a',
      memberRole: 'ORG_MANAGER',
      systemRole: 'BLOOD_BANK',
      status: 'ACTIVE'
    });

    // Cross-organization isolation: Manager Alpha cannot inspect or invite for Bank Beta
    const crossList = await request(app).get('/api/organizations/org_bank_b/members').set('Authorization', `Bearer ${mgrAToken}`);
    assert.strictEqual(crossList.status, 403);
    const crossInvite = await request(app)
      .post('/api/organizations/org_bank_b/invitations')
      .set('Authorization', `Bearer ${mgrAToken}`)
      .send({ email: 'attacker@bankb.org', role: 'STAFF' });
    assert.strictEqual(crossInvite.status, 403);

    // Prevent escalating via invitation role=ADMIN
    const adminEsc = await request(app)
      .post('/api/organizations/org_bank_a/invitations')
      .set('Authorization', `Bearer ${mgrAToken}`)
      .send({ email: 'staff1@banka.org', role: 'ADMIN' });
    assert.strictEqual(adminEsc.status, 400);

    // Valid invitation created for staff1@banka.org
    const invRes = await request(app)
      .post('/api/organizations/org_bank_a/invitations')
      .set('Authorization', `Bearer ${mgrAToken}`)
      .send({ email: 'staff1@banka.org', role: 'STAFF' });
    assert.strictEqual(invRes.status, 201);
    const inviteId = invRes.body.data.id;
    const inviteCode = invRes.body.data.inviteCode;

    // Wrong email cannot accept
    const wrongUserToken = await seedVerifiedUser({ id: 'usr_wrong', name: 'Wrong User', email: 'other@obms.test' });
    const wrongAccept = await request(app)
      .post('/api/organizations/invitations/accept')
      .set('Authorization', `Bearer ${wrongUserToken}`)
      .send({ inviteId });
    assert.strictEqual(wrongAccept.status, 403);

    // Matching verified user accepts via inviteCode cleanly
    const targetToken = await seedVerifiedUser({ id: 'usr_staff_join', name: 'New Staff', email: 'staff1@banka.org' });
    const myInvRes = await request(app).get('/api/organizations/invitations/my').set('Authorization', `Bearer ${targetToken}`);
    assert.strictEqual(myInvRes.status, 200);
    assert.strictEqual(myInvRes.body.data.length, 1);

    const acceptRes = await request(app)
      .post('/api/organizations/invitations/accept')
      .set('Authorization', `Bearer ${targetToken}`)
      .send({ inviteCode });
    assert.strictEqual(acceptRes.status, 200);
    assert.strictEqual(acceptRes.body.data.role, 'STAFF');
    assert.strictEqual(acceptRes.body.data.bloodBankId, 'bank-1');

    // Audit log must redact inviteCode / inviteToken secrets
    const audits = await request(app).get('/api/admin/audit-logs?search=CREATE_ORG_INVITATION').set('Authorization', `Bearer ${adminToken}`);
    assert.strictEqual(JSON.stringify(audits.body.data).includes(inviteCode), false);

    // Admin suspension of Bank Alpha immediately revokes organization access and increments member tokenVersion
    const suspRes = await request(app)
      .put('/api/organizations/org_bank_a/review')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'SUSPEND', note: 'Temporary compliance hold' });
    assert.strictEqual(suspRes.status, 200);
    assert.strictEqual(suspRes.body.data.status, 'SUSPENDED');

    const postSuspendCall = await request(app).get('/api/blood-requests').set('Authorization', `Bearer ${targetToken}`);
    assert.strictEqual(postSuspendCall.status, 401);
  });

  test('Blood request coordination supports acknowledgement, No-Stock wait, safe referral, hospital org scoping & receipt confirmation', async () => {
    const now = admin.firestore.Timestamp.now();
    await db.collection('organizations').doc('org_hosp_1').set({
      orgId: 'org_hosp_1',
      name: 'Metro Cardiac Hospital',
      organizationType: 'HOSPITAL',
      status: 'VERIFIED',
      city: 'Mumbai',
      isActive: true,
      createdAt: now,
      updatedAt: now
    });

    const hospToken = await seedVerifiedUser({
      id: 'usr_hosp_1',
      name: 'Dr. Kavita Shah',
      email: 'kavita@metrocardiac.org',
      role: 'HOSPITAL',
      organizationId: 'org_hosp_1',
      organizationType: 'HOSPITAL',
      organizationName: 'Metro Cardiac Hospital'
    });
    const otherHospToken = await seedVerifiedUser({
      id: 'usr_hosp_2',
      name: 'Other Hospital Lead',
      email: 'other@hospital2.org',
      role: 'HOSPITAL',
      organizationId: 'org_hosp_2',
      organizationType: 'HOSPITAL',
      organizationName: 'Other Hospital'
    });

    // Clear AB+ stock at bank-2 so we can test No-Stock acknowledgement + safe referral to bank-3 (which has AB+ in mock seed!)
    const reqRes = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${hospToken}`)
      .send({
        blood_group: 'AB+',
        component: 'WHOLE_BLOOD',
        units_required: 2,
        hospital: 'Metro Cardiac Hospital',
        location: 'Mumbai',
        bloodBankId: 'bank-2',
        urgency: 'HIGH',
        required_date: new Date(Date.now() + 86400000).toISOString().split('T')[0],
        notes: 'Pre-op reserve'
      });
    assert.strictEqual(reqRes.status, 201);
    const reqId = reqRes.body.data.id;

    // Other hospital CANNOT view or message this request
    const crossReq = await request(app).get(`/api/blood-requests/${reqId}/details`).set('Authorization', `Bearer ${otherHospToken}`);
    assert.strictEqual(crossReq.status, 403);

    // Direct approval at bank-2 fails with 409 (no AB+ stock at bank-2)
    const noStockApprove = await request(app)
      .put(`/api/blood-requests/${reqId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'APPROVED' });
    assert.strictEqual(noStockApprove.status, 409);

    // Admin acknowledges and marks WAITING_FOR_STOCK -> persists message + alternatives + notifies hospital!
    const ackRes = await request(app)
      .post(`/api/blood-requests/${reqId}/respond`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'WAITING_FOR_STOCK', message: 'AB+ temporarily out of stock at Regional Red Cross; checking nearby verified centre.' });
    assert.strictEqual(ackRes.status, 200);
    assert.strictEqual(ackRes.body.data.request.coordinationStatus, 'WAITING_FOR_STOCK');
    assert.ok(ackRes.body.data.inventoryAvailability.alternativesFromVerifiedBanks.some((b) => b.bankId === 'bank-3'));

    // Admin refers request to bank-3 (verified bank with 9 AB+ units!)
    const referRes = await request(app)
      .post(`/api/blood-requests/${reqId}/respond`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'REFER', referToBankId: 'bank-3', message: 'Referred to Apollo Lifeline Blood Centre.' });
    assert.strictEqual(referRes.status, 200);
    assert.strictEqual(referRes.body.data.request.coordinationStatus, 'REFERRED');
    assert.strictEqual(referRes.body.data.request.bloodBankId, 'bank-3');

    // Now approval at referred verified bank-3 succeeds atomically!
    const approveRes = await request(app)
      .put(`/api/blood-requests/${reqId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'APPROVED' });
    assert.strictEqual(approveRes.status, 200);
    assert.strictEqual(approveRes.body.data.requestStatus, 'APPROVED');

    // Hospital confirms physical receipt without being able to fake clinical FULFILLED status
    const hospFulfillBlocked = await request(app)
      .put(`/api/blood-requests/${reqId}`)
      .set('Authorization', `Bearer ${hospToken}`)
      .send({ status: 'FULFILLED' });
    assert.strictEqual(hospFulfillBlocked.status, 403);

    const receiptRes = await request(app)
      .post(`/api/blood-requests/${reqId}/confirm-receipt`)
      .set('Authorization', `Bearer ${hospToken}`)
      .send({ note: 'Received 2 units sealed at Metro Cardiac blood issue desk.' });
    assert.strictEqual(receiptRes.status, 200);
    assert.ok(receiptRes.body.data.request.hospitalReceiptConfirmedAt);

    // Check donor/hospital notifications populated cleanly
    const notifsRes = await request(app).get('/api/notifications').set('Authorization', `Bearer ${hospToken}`);
    assert.strictEqual(notifsRes.status, 200);
    assert.ok(notifsRes.body.data.length >= 3);
  });

  test('Appointments reject confirming overdue past slots, support future rescheduling & cancellation reason, and dry-run migration runs read-only', async () => {
    await db.collection('bloodBanks').doc('bank-1').update({
      isVerified: true,
      isActive: true,
      operatingStatus: 'OPEN'
    });
    const donorToken = await seedVerifiedUser({ id: 'usr_appt_donor', name: 'Appt Donor', email: 'apptdonor@obms.test' });
    await db.collection('donors').doc('usr_appt_donor').set({ donorId: 'usr_appt_donor', userId: 'usr_appt_donor', bloodGroup: 'O+', isEligible: true, isActive: true });

    await db.collection('appointments').doc('appt_past_overdue').set({
      appointmentId: 'appt_past_overdue',
      donorId: 'usr_appt_donor',
      bloodBankId: 'bank-1',
      appointmentDate: admin.firestore.Timestamp.fromDate(new Date('2020-02-10')),
      appointmentTime: '09:30',
      appointmentStatus: 'SCHEDULED',
      createdAt: admin.firestore.Timestamp.now(),
      updatedAt: admin.firestore.Timestamp.now()
    });

    // Overdue appointment confirmation strictly refused
    const pastConfirm = await request(app)
      .put('/api/appointments/appt_past_overdue')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'CONFIRMED' });
    assert.strictEqual(pastConfirm.status, 400);

    // Reschedule to tomorrow -> succeeds & allows confirmation!
    const tomorrow = new Date(Date.now() + 86400000).toISOString().split('T')[0];
    const resched = await request(app)
      .put('/api/appointments/appt_past_overdue')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ appointmentDate: tomorrow, appointmentTime: '11:00' });
    assert.strictEqual(resched.status, 200);
    assert.strictEqual(resched.body.data.isOverdue, false);

    const futureConfirm = await request(app)
      .put('/api/appointments/appt_past_overdue')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'CONFIRMED' });
    assert.strictEqual(futureConfirm.status, 200);
    assert.strictEqual(futureConfirm.body.data.status, 'CONFIRMED');

    // Cancel with explicit reason notifies donor
    const cancelRes = await request(app)
      .put('/api/appointments/appt_past_overdue')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'CANCELLED', cancellationReason: 'Donor requested postponement due to cold symptoms' });
    assert.strictEqual(cancelRes.status, 200);
    assert.strictEqual(cancelRes.body.data.cancellationReason, 'Donor requested postponement due to cold symptoms');

    // Dry-run schema migration tool reports non-mutating diagnostics cleanly
    const dryReport = await runDryRun();
    assert.strictEqual(dryReport.dryRun, true);
    assert.strictEqual(dryReport.applied, false);
    assert.ok(typeof dryReport.bloodBanksTotal === 'number');
  });

  test('Enforces expired/replayed/unverified invitation blocks, pending/rejected org lockout, cross-bank isolation, and portal routing boundaries', async () => {
    const now = admin.firestore.Timestamp.now();
    await db.collection('organizations').doc('org_pending_1').set({
      orgId: 'org_pending_1',
      name: 'Pending Regional Bank',
      organizationType: 'BLOOD_BANK',
      status: 'PENDING_VERIFICATION',
      linkedBloodBankId: 'bank-1',
      isActive: true,
      createdAt: now,
      updatedAt: now
    });
    const pendingLinkedStaffToken = await seedVerifiedUser({
      id: 'usr_pending_linked',
      name: 'Premature Staff',
      email: 'pendingstaff@obms.test',
      role: 'STAFF',
      organizationId: 'org_pending_1',
      organizationType: 'BLOOD_BANK',
      organizationName: 'Pending Regional Bank',
      bloodBankId: 'bank-1'
    });

    // Pending organization member cannot perform privileged inventory writes (blocked 403)
    const blockedInvCreate = await request(app)
      .post('/api/blood/inventory')
      .set('Authorization', `Bearer ${pendingLinkedStaffToken}`)
      .send({ bloodBankId: 'bank-1', bloodGroup: 'O+', componentType: 'Whole Blood', quantity: 2 });
    assert.strictEqual(blockedInvCreate.status, 403);

    // Rejected organization cannot access privileged writes either
    await db.collection('organizations').doc('org_pending_1').update({ status: 'REJECTED' });
    const rejectedInvCreate = await request(app)
      .post('/api/blood/inventory')
      .set('Authorization', `Bearer ${pendingLinkedStaffToken}`)
      .send({ bloodBankId: 'bank-1', bloodGroup: 'O+', componentType: 'Whole Blood', quantity: 2 });
    assert.strictEqual(rejectedInvCreate.status, 403);

    // Verified Staff for Bank 1 cannot write or modify Bank 2 inventory/appointments (cross-facility IDOR blocked 403)
    const staffBank1Token = await seedVerifiedUser({
      id: 'usr_staff_b1_only',
      name: 'Staff Bank 1',
      email: 'staffb1@obms.test',
      role: 'STAFF',
      bloodBankId: 'bank-1'
    });
    const crossBankInv = await request(app)
      .post('/api/blood/inventory')
      .set('Authorization', `Bearer ${staffBank1Token}`)
      .send({ bloodBankId: 'bank-2', bloodGroup: 'A+', componentType: 'Whole Blood', quantity: 3 });
    assert.strictEqual(crossBankInv.status, 403);

    // Expired invitation rejected with 410; Replay of already ACCEPTED invitation rejected with 409; Unverified invitee rejected 403
    await db.collection('organizations').doc('org_ver_inv').set({
      orgId: 'org_ver_inv',
      name: 'Verified Invite Bank',
      organizationType: 'BLOOD_BANK',
      status: 'VERIFIED',
      linkedBloodBankId: 'bank-1',
      isActive: true,
      createdAt: now,
      updatedAt: now
    });
    const mgrToken = await seedVerifiedUser({
      id: 'usr_mgr_inv',
      name: 'Mgr Inv',
      email: 'mgrinv@obms.test',
      role: 'BLOOD_BANK',
      organizationId: 'org_ver_inv',
      bloodBankId: 'bank-1'
    });
    await db.collection('organizationMembers').doc('org_ver_inv_usr_mgr_inv').set({
      memberId: 'org_ver_inv_usr_mgr_inv',
      orgId: 'org_ver_inv',
      userId: 'usr_mgr_inv',
      memberRole: 'ORG_MANAGER',
      systemRole: 'BLOOD_BANK',
      status: 'ACTIVE'
    });

    const expInv = await request(app)
      .post('/api/organizations/org_ver_inv/invitations')
      .set('Authorization', `Bearer ${mgrToken}`)
      .send({ email: 'latejoiner@obms.test', role: 'STAFF' });
    assert.strictEqual(expInv.status, 201);
    await db.collection('organizationInvitations').doc(expInv.body.data.id).update({
      expiresAt: admin.firestore.Timestamp.fromDate(new Date(Date.now() - 3600000))
    });
    const lateToken = await seedVerifiedUser({ id: 'usr_late_join', name: 'Late Join', email: 'latejoiner@obms.test' });
    const expiredAccept = await request(app)
      .post('/api/organizations/invitations/accept')
      .set('Authorization', `Bearer ${lateToken}`)
      .send({ inviteCode: expInv.body.data.inviteCode });
    assert.strictEqual(expiredAccept.status, 410);

    // Valid invitation accept + replay block (409)
    const goodInv = await request(app)
      .post('/api/organizations/org_ver_inv/invitations')
      .set('Authorization', `Bearer ${mgrToken}`)
      .send({ email: 'replay@obms.test', role: 'STAFF' });
    assert.strictEqual(goodInv.status, 201);
    const replayToken = await seedVerifiedUser({ id: 'usr_replay', name: 'Replay User', email: 'replay@obms.test' });
    const firstAccept = await request(app)
      .post('/api/organizations/invitations/accept')
      .set('Authorization', `Bearer ${replayToken}`)
      .send({ inviteCode: goodInv.body.data.inviteCode });
    assert.strictEqual(firstAccept.status, 200);
    const replayAccept = await request(app)
      .post('/api/organizations/invitations/accept')
      .set('Authorization', `Bearer ${replayToken}`)
      .send({ inviteCode: goodInv.body.data.inviteCode });
    assert.strictEqual(replayAccept.status, 409);

    // Unverified user blocked from accepting invitation
    const unverInv = await request(app)
      .post('/api/organizations/org_ver_inv/invitations')
      .set('Authorization', `Bearer ${mgrToken}`)
      .send({ email: 'unverified_join@obms.test', role: 'STAFF' });
    assert.strictEqual(unverInv.status, 201);
    const passwordHash = await bcrypt.hash('Pass@1234', 10);
    await db.collection('users').doc('usr_unver_join').set({
      userId: 'usr_unver_join',
      name: 'Unverified Invitee',
      email: 'unverified_join@obms.test',
      role: 'USER',
      isActive: true,
      isVerified: false,
      emailVerified: false,
      tokenVersion: 0,
      passwordHash,
      createdAt: now,
      updatedAt: now
    });
    const unverLogin = await request(app).post('/api/auth/login').send({ email: 'unverified_join@obms.test', password: 'Pass@1234' });
    const unverAccept = await request(app)
      .post('/api/organizations/invitations/accept')
      .set('Authorization', `Bearer ${unverLogin.body.data.token}`)
      .send({ inviteCode: unverInv.body.data.inviteCode });
    assert.strictEqual(unverAccept.status, 403);
  });
});
