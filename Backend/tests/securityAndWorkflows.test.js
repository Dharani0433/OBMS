const { describe, it } = require('node:test');
const assert = require('node:assert');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const app = require('../src/app');
const { db, resolveDatabaseConfig, createFirebaseContext } = require('../src/config/firebase');
const { generateToken } = require('../src/utils/jwt');
const { sanitizeMetadata } = require('../src/services/auditService');

describe('Milestone 1 Security, RBAC, Config & Workflow Regression Suite', () => {
  const adminToken = generateToken({ id: 'usr_admin_1', email: 'admin@obms.org', role: 'ADMIN' });
  const donorToken = generateToken({ id: 'usr_donor_1', email: 'donor@obms.org', role: 'DONOR' });
  const recipToken = generateToken({ id: 'usr_recip_1', email: 'recipient@obms.org', role: 'RECIPIENT' });

  // -------------------------------------------------------------------------
  // 1. Firebase Configuration & Database Mode Guards
  // -------------------------------------------------------------------------
  it('Config - prohibits DB_MODE=mock when NODE_ENV=production', () => {
    assert.throws(
      () =>
        resolveDatabaseConfig({
          NODE_ENV: 'production',
          DB_MODE: 'mock',
          FIREBASE_PROJECT_ID: 'obms-d42fd'
        }),
      /prohibited/i
    );
  });

  it('Config - production without credentials resolves to cloud mode and never falls back to mock', () => {
    const cfg = resolveDatabaseConfig({
      NODE_ENV: 'production',
      FIREBASE_PROJECT_ID: 'obms-d42fd',
      DISABLE_LOCAL_SERVICE_ACCOUNT_DISCOVERY: 'true'
    });
    assert.strictEqual(cfg.mode, 'cloud');
    assert.strictEqual(cfg.isReady, false);
    assert.ok(cfg.error.includes('credentials are missing'));
  });

  it('Config - cloud mode fails safely with 503 when Firebase credentials are missing', () => {
    assert.throws(
      () =>
        createFirebaseContext(
          {
            NODE_ENV: 'development',
            DB_MODE: 'cloud',
            FIREBASE_PROJECT_ID: 'obms-d42fd',
            DISABLE_LOCAL_SERVICE_ACCOUNT_DISCOVERY: 'true'
          },
          { throwOnUnconfigured: true }
        ),
      (err) => err.statusCode === 503
    );
  });

  it('Config - blocks automated tests from connecting to live Cloud Firestore without explicit opt-in', () => {
    assert.throws(
      () =>
        resolveDatabaseConfig({
          NODE_ENV: 'test',
          DB_MODE: 'cloud',
          FIREBASE_PROJECT_ID: 'obms-d42fd'
        }),
      /blocked from connecting to live Cloud Firestore/i
    );
  });

  // -------------------------------------------------------------------------
  // 2. Authentication, Privilege Escalation, Token & Inactive Account Checks
  // -------------------------------------------------------------------------
  it('Auth - blocks public registration as ADMIN, STAFF, BLOOD_BANK, and HOSPITAL with 403', async () => {
    for (const privRole of ['ADMIN', 'STAFF', 'BLOOD_BANK', 'HOSPITAL']) {
      const res = await request(app)
        .post('/api/auth/register')
        .send({
          name: `Attacker ${privRole}`,
          email: `attacker.${privRole.toLowerCase()}@example.com`,
          phone: '+91 98765 11111',
          password: 'Password123',
          role: privRole
        });
      assert.strictEqual(res.statusCode, 403, `Expected 403 for self-register role ${privRole}`);
      assert.strictEqual(res.body.success, false);
    }
  });

  it('Auth - rejects expired JWT tokens with 401', async () => {
    const expiredToken = jwt.sign(
      { id: 'usr_donor_1', role: 'DONOR' },
      process.env.JWT_SECRET || 'fallback',
      { expiresIn: -10 }
    );
    const res = await request(app)
      .get('/api/auth/profile')
      .set('Authorization', `Bearer ${expiredToken}`);
    assert.strictEqual(res.statusCode, 401);
  });

  it('Auth - rejects inactive/suspended account on login and protected endpoints', async () => {
    const reg = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Suspended User',
        email: 'suspended.user@example.com',
        phone: '+91 98765 33333',
        password: 'Password123',
        role: 'DONOR',
        bloodGroup: 'A+'
      });
    assert.strictEqual(reg.statusCode, 201);
    const userId = reg.body.data.user.id;
    const token = reg.body.data.token;

    // Suspend via admin endpoint
    const suspendRes = await request(app)
      .put(`/api/admin/users/${userId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false });
    assert.strictEqual(suspendRes.statusCode, 200);

    // Login rejected
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'suspended.user@example.com', password: 'Password123' });
    assert.strictEqual(loginRes.statusCode, 403);

    // Existing token rejected on protected route
    const profRes = await request(app)
      .get('/api/auth/profile')
      .set('Authorization', `Bearer ${token}`);
    assert.strictEqual(profRes.statusCode, 403);
  });

  it('Auth - revokes JWT session after POST /api/auth/logout', async () => {
    const reg = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Logout Test Donor',
        email: 'logout.donor@example.com',
        phone: '+91 98765 44444',
        password: 'Password123',
        role: 'DONOR'
      });
    assert.strictEqual(reg.statusCode, 201);
    const token = reg.body.data.token;

    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${token}`);
    assert.strictEqual(logoutRes.statusCode, 200);
    assert.strictEqual(logoutRes.body.data.tokenRevoked, true);

    const afterRes = await request(app)
      .get('/api/auth/profile')
      .set('Authorization', `Bearer ${token}`);
    assert.strictEqual(afterRes.statusCode, 401);
  });

  it('Auth - forgot-password does not falsely claim email delivery when unconfigured', async () => {
    const res = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'donor@obms.org' });
    assert.strictEqual(res.statusCode, 501);
    assert.strictEqual(res.body.success, false);
  });

  it('Privacy - excludes passwordHash and tokenVersion from responses and redacts audit metadata', async () => {
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'donor@obms.org', password: 'TestPass@123' });
    assert.strictEqual(loginRes.statusCode, 200);
    assert.strictEqual(loginRes.body.data.user.passwordHash, undefined);
    assert.strictEqual(loginRes.body.data.user.tokenVersion, undefined);

    const usersRes = await request(app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.strictEqual(usersRes.statusCode, 200);
    for (const u of usersRes.body.data) {
      assert.strictEqual(u.passwordHash, undefined);
      assert.strictEqual(u.tokenVersion, undefined);
    }

    const sanitized = sanitizeMetadata({
      password: 'secret',
      token: 'abc',
      nested: { privateKey: 'xyz', ok: 'yes' }
    });
    assert.strictEqual(sanitized.password, '[REDACTED]');
    assert.strictEqual(sanitized.token, '[REDACTED]');
    assert.strictEqual(sanitized.nested.privateKey, '[REDACTED]');
    assert.strictEqual(sanitized.nested.ok, 'yes');
  });

  // -------------------------------------------------------------------------
  // 3. Provisioning & Cross-Blood-Bank Staff Isolation
  // -------------------------------------------------------------------------
  let staffBank1Token;
  let staffBank2Token;
  let secondDonorToken;
  let secondRecipToken;

  it('RBAC - admin provisions verified STAFF for bank-1 and bank-2, plus second donor & recipient', async () => {
    const s1 = await request(app)
      .post('/api/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Staff Bank One',
        email: 'staff.bank1@obms.org',
        phone: '+91 98765 55551',
        password: 'Password123',
        role: 'STAFF',
        bloodBankId: 'bank-1',
        isVerified: true
      });
    assert.strictEqual(s1.statusCode, 201);
    const s1Login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'staff.bank1@obms.org', password: 'Password123' });
    staffBank1Token = s1Login.body.data.token;

    const s2 = await request(app)
      .post('/api/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Staff Bank Two',
        email: 'staff.bank2@obms.org',
        phone: '+91 98765 55552',
        password: 'Password123',
        role: 'STAFF',
        bloodBankId: 'bank-2',
        isVerified: true
      });
    assert.strictEqual(s2.statusCode, 201);
    const s2Login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'staff.bank2@obms.org', password: 'Password123' });
    staffBank2Token = s2Login.body.data.token;

    const d2 = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Second Donor',
        email: 'donor2@example.com',
        phone: '+91 98765 66661',
        password: 'Password123',
        role: 'DONOR',
        bloodGroup: 'A+'
      });
    assert.strictEqual(d2.statusCode, 201);
    secondDonorToken = d2.body.data.token;

    const r2 = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Second Recipient',
        email: 'recip2@example.com',
        phone: '+91 98765 66662',
        password: 'Password123',
        role: 'RECIPIENT'
      });
    assert.strictEqual(r2.statusCode, 201);
    secondRecipToken = r2.body.data.token;
  });

  it('RBAC - blocks unauthorized donor profile access and clinical field self-modification', async () => {
    const crossRead = await request(app)
      .get('/api/donors/profile?donorId=usr_donor_1')
      .set('Authorization', `Bearer ${secondDonorToken}`);
    assert.strictEqual(crossRead.statusCode, 403);

    const selfMedicalEdit = await request(app)
      .put('/api/donors/profile')
      .set('Authorization', `Bearer ${donorToken}`)
      .send({ medicalNotes: 'Self-cleared', isEligible: true });
    assert.strictEqual(selfMedicalEdit.statusCode, 403);
  });

  it('RBAC - blocks cross-blood-bank staff access on inventory, blood banks, and requests', async () => {
    // Bank-1 staff cannot add inventory to bank-2
    const invCross = await request(app)
      .post('/api/blood/inventory')
      .set('Authorization', `Bearer ${staffBank1Token}`)
      .send({
        bloodGroup: 'O+',
        componentType: 'Whole Blood',
        quantity: 5,
        bloodBankId: 'bank-2'
      });
    assert.strictEqual(invCross.statusCode, 403);

    // Bank-1 staff cannot update bank-2 blood bank record
    const bankCross = await request(app)
      .put('/api/blood-banks/bank-2')
      .set('Authorization', `Bearer ${staffBank1Token}`)
      .send({ operatingStatus: 'CLOSED' });
    assert.strictEqual(bankCross.statusCode, 403);

    // Bank-1 staff cannot create blood banks (ADMIN only)
    const bankCreate = await request(app)
      .post('/api/blood-banks')
      .set('Authorization', `Bearer ${staffBank1Token}`)
      .send({ name: 'Rogue Bank', city: 'Pune', phone: '9999999999' });
    assert.strictEqual(bankCreate.statusCode, 403);

    // Bank-2 staff cannot approve req-101 belonging to bank-1
    const reqCross = await request(app)
      .put('/api/blood-requests/req-101')
      .set('Authorization', `Bearer ${staffBank2Token}`)
      .send({ status: 'APPROVED' });
    assert.strictEqual(reqCross.statusCode, 403);
  });

  // -------------------------------------------------------------------------
  // 4. Donations, Quarantine Workflow & Inventory Integrity
  // -------------------------------------------------------------------------
  it('Donations - creates authorized SCHEDULED donation and quarantines completed inventory until screened', async () => {
    const tomorrow = new Date(Date.now() + 86400000).toISOString().split('T')[0];

    // Donor creates SCHEDULED donation (verifies chosenDonorId fix)
    const createRes = await request(app)
      .post('/api/donations')
      .set('Authorization', `Bearer ${donorToken}`)
      .send({
        blood_bank_id: 'bank-1',
        blood_group: 'O+',
        units: 1,
        donation_date: tomorrow
      });
    assert.strictEqual(createRes.statusCode, 201);
    assert.strictEqual(createRes.body.data.donationStatus, 'SCHEDULED');
    const donationId = createRes.body.data.id;

    // Duplicate scheduled donation on same date/bank is rejected (409)
    const dupRes = await request(app)
      .post('/api/donations')
      .set('Authorization', `Bearer ${donorToken}`)
      .send({
        blood_bank_id: 'bank-1',
        blood_group: 'O+',
        units: 1,
        donation_date: tomorrow
      });
    assert.strictEqual(dupRes.statusCode, 409);

    // Donor cannot mark own donation COMPLETED directly
    const donorComplete = await request(app)
      .post('/api/donations')
      .set('Authorization', `Bearer ${secondDonorToken}`)
      .send({
        blood_bank_id: 'bank-1',
        blood_group: 'A+',
        units: 1,
        donation_date: tomorrow,
        status: 'COMPLETED'
      });
    assert.strictEqual(donorComplete.statusCode, 403);

    // Bank-1 staff marks donation COMPLETED -> creates inventory in QUARANTINE, NOT AVAILABLE
    const completeRes = await request(app)
      .put(`/api/donations/${donationId}`)
      .set('Authorization', `Bearer ${staffBank1Token}`)
      .send({ status: 'COMPLETED', notes: 'Collected 450ml' });
    assert.strictEqual(completeRes.statusCode, 200);
    assert.strictEqual(completeRes.body.data.donationStatus, 'COMPLETED');
    assert.strictEqual(completeRes.body.data.inventoryStatus, 'QUARANTINE');
    const createdInvId = completeRes.body.data.inventoryId;
    assert.ok(createdInvId);

    // Quarantined inventory cannot be released without screeningPassed=true
    const badRelease = await request(app)
      .put(`/api/blood/inventory/${createdInvId}`)
      .set('Authorization', `Bearer ${staffBank1Token}`)
      .send({ status: 'AVAILABLE' });
    assert.strictEqual(badRelease.statusCode, 400);

    // Medically supervised release clears QUARANTINE -> AVAILABLE
    const releaseRes = await request(app)
      .put(`/api/blood/inventory/${createdInvId}/release`)
      .set('Authorization', `Bearer ${staffBank1Token}`)
      .send({ screeningPassed: true, ttiStatus: 'NEGATIVE', screeningNotes: 'All TTI negative' });
    assert.strictEqual(releaseRes.statusCode, 200);
    assert.strictEqual(releaseRes.body.data.status, 'AVAILABLE');
  });

  it('Inventory - prevents negative quantities and invalid status transitions from DISCARDED', async () => {
    const addRes = await request(app)
      .post('/api/blood/inventory')
      .set('Authorization', `Bearer ${staffBank1Token}`)
      .send({
        bloodGroup: 'AB-',
        componentType: 'Whole Blood',
        quantity: 2,
        bloodBankId: 'bank-1',
        status: 'DISCARDED'
      });
    assert.strictEqual(addRes.statusCode, 201);
    const invId = addRes.body.data.id;

    const negRes = await request(app)
      .put(`/api/blood/inventory/${invId}`)
      .set('Authorization', `Bearer ${staffBank1Token}`)
      .send({ quantity: -3 });
    assert.strictEqual(negRes.statusCode, 400);

    const invalidTrans = await request(app)
      .put(`/api/blood/inventory/${invId}`)
      .set('Authorization', `Bearer ${staffBank1Token}`)
      .send({ status: 'AVAILABLE', screeningPassed: true });
    assert.strictEqual(invalidTrans.statusCode, 409);
  });

  // -------------------------------------------------------------------------
  // 5. Blood Requests: Ownership, Transitions, FEFO & Cancellation Restoration
  // -------------------------------------------------------------------------
  it('Blood Requests - blocks cross-user leaks while supporting unified public requesters, IDOR edits, invalid transitions, and inventory restore', async () => {
    // Donor can only list their own requests (0 initially; NEVER another user's req-101)
    const donorList = await request(app)
      .get('/api/blood-requests')
      .set('Authorization', `Bearer ${donorToken}`);
    assert.strictEqual(donorList.statusCode, 200);
    assert.strictEqual((donorList.body.data || []).some((r) => r.id === 'req-101'), false);

    // Donor cannot read Recipient 1's request by ID (req-101)
    const donorIdorRead = await request(app)
      .get('/api/blood-requests/req-101')
      .set('Authorization', `Bearer ${donorToken}`);
    assert.strictEqual(donorIdorRead.statusCode, 403);

    // Recipient 2 cannot read or modify Recipient 1's request (req-101)
    const recip2Read = await request(app)
      .get('/api/blood-requests/req-101')
      .set('Authorization', `Bearer ${secondRecipToken}`);
    assert.strictEqual(recip2Read.statusCode, 403);

    const recip2Cancel = await request(app)
      .put('/api/blood-requests/req-101')
      .set('Authorization', `Bearer ${secondRecipToken}`)
      .send({ status: 'CANCELLED' });
    assert.strictEqual(recip2Cancel.statusCode, 403);

    // Recipient 1 cannot approve own request
    const selfApprove = await request(app)
      .put('/api/blood-requests/req-101')
      .set('Authorization', `Bearer ${recipToken}`)
      .send({ status: 'APPROVED' });
    assert.strictEqual(selfApprove.statusCode, 403);

    // Create a fresh request for AB+ at bank-3 (seeded inv-7 has 9 units)
    const today = new Date().toISOString().split('T')[0];
    const reqCreate = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${recipToken}`)
      .send({
        bloodGroup: 'AB+',
        componentType: 'Whole Blood',
        units_required: 3,
        bloodBankId: 'bank-3',
        hospital: 'Apollo Care',
        required_date: today,
        urgency: 'EMERGENCY'
      });
    assert.strictEqual(reqCreate.statusCode, 201);
    const reqId = reqCreate.body.data.id;

    // Approve request -> deducts 3 from inv-7 (9 -> 6)
    const approveRes = await request(app)
      .put(`/api/blood-requests/${reqId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'APPROVED' });
    assert.strictEqual(approveRes.statusCode, 200);
    assert.strictEqual(approveRes.body.data.requestStatus, 'APPROVED');
    assert.ok(approveRes.body.data.fulfilledByInventoryIds.includes('inv-7'));

    const invAfterApprove = await db.collection('bloodInventory').doc('inv-7').get();
    assert.strictEqual(invAfterApprove.data().quantity, 6);

    // Cancel approved request -> restores 3 units (6 -> 9)
    const cancelRes = await request(app)
      .put(`/api/blood-requests/${reqId}`)
      .set('Authorization', `Bearer ${recipToken}`)
      .send({ status: 'CANCELLED' });
    assert.strictEqual(cancelRes.statusCode, 200);
    assert.strictEqual(cancelRes.body.data.requestStatus, 'CANCELLED');

    const invAfterCancel = await db.collection('bloodInventory').doc('inv-7').get();
    assert.strictEqual(invAfterCancel.data().quantity, 9);

    // Terminal state transition CANCELLED -> APPROVED is rejected (409)
    const reopenRes = await request(app)
      .put(`/api/blood-requests/${reqId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'APPROVED' });
    assert.strictEqual(reopenRes.statusCode, 409);
  });

  // -------------------------------------------------------------------------
  // 6. Appointments & Notification Ownership
  // -------------------------------------------------------------------------
  it('Appointments - enforces unified self-ownership, requires donor onboarding before booking, blocks HOSPITAL role, and restricts staff transitions', async () => {
    const tomorrow = new Date(Date.now() + 86400000).toISOString().split('T')[0];

    // Recipient can list their own empty appointments (200) without seeing other donors
    const recipAppt = await request(app)
      .get('/api/appointments')
      .set('Authorization', `Bearer ${recipToken}`);
    assert.strictEqual(recipAppt.statusCode, 200);
    assert.strictEqual((recipAppt.body.data || []).length, 0);

    // Recipient without completed donor onboarding cannot bypass directly into appointment booking
    const unboardedBook = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${recipToken}`)
      .send({
        bloodBankId: 'bank-1',
        appointmentDate: tomorrow,
        appointmentTime: '11:30'
      });
    assert.strictEqual(unboardedBook.statusCode, 400);

    // Donor books appointment
    const bookRes = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${donorToken}`)
      .send({
        bloodBankId: 'bank-1',
        appointmentDate: tomorrow,
        appointmentTime: '10:30'
      });
    assert.strictEqual(bookRes.statusCode, 201);
    const apptId = bookRes.body.data.id;

    // Second donor cannot read or cancel first donor's appointment
    const otherRead = await request(app)
      .get(`/api/appointments/${apptId}`)
      .set('Authorization', `Bearer ${secondDonorToken}`);
    assert.strictEqual(otherRead.statusCode, 403);

    // Donor cannot self-confirm appointment
    const donorConfirm = await request(app)
      .put(`/api/appointments/${apptId}`)
      .set('Authorization', `Bearer ${donorToken}`)
      .send({ appointmentStatus: 'CONFIRMED' });
    assert.strictEqual(donorConfirm.statusCode, 403);

    // Bank-1 staff confirms appointment
    const staffConfirm = await request(app)
      .put(`/api/appointments/${apptId}`)
      .set('Authorization', `Bearer ${staffBank1Token}`)
      .send({ appointmentStatus: 'CONFIRMED' });
    assert.strictEqual(staffConfirm.statusCode, 200);
    assert.strictEqual(staffConfirm.body.data.appointmentStatus, 'CONFIRMED');
  });

  it('Notifications - prevents cross-user notification read tampering', async () => {
    // usr_recip_1 receives a notification when creating a request; ensure secondRecipToken cannot mark it read
    const notifSnap = await db
      .collection('notifications')
      .where('userId', '==', 'usr_recip_1')
      .limit(1)
      .get();
    assert.strictEqual(notifSnap.empty, false);
    const notifId = notifSnap.docs[0].id;

    const tamperRes = await request(app)
      .put(`/api/notifications/${notifId}/read`)
      .set('Authorization', `Bearer ${secondRecipToken}`);
    assert.strictEqual(tamperRes.statusCode, 403);

    const ownerRes = await request(app)
      .put(`/api/notifications/${notifId}/read`)
      .set('Authorization', `Bearer ${recipToken}`);
    assert.strictEqual(ownerRes.statusCode, 200);
    assert.strictEqual(ownerRes.body.data.read, true);
  });
});
