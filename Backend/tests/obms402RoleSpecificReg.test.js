const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');

process.env.NODE_ENV = 'test';
process.env.DB_MODE = 'mock';
process.env.FIREBASE_AUTH_ENABLED = 'false';
process.env.JWT_SECRET = 'test_jwt_secret_for_obms_v402_rolespec';

const app = require('../src/app');
const { db, admin } = require('../src/config/firebase');
const { generateToken } = require('../src/utils/jwt');
const authService = require('../src/services/authService');

describe('OBMS v4.0.2 — Role-Specific Registration, Institutional Onboarding & Draft Safeguards', () => {
  let existingIndividualUid = 'ind_v402_1';
  let existingIndividualToken;

  beforeEach(async () => {
    if (typeof db.reset === 'function') db.reset();
    const now = admin.firestore.Timestamp.now();
    await db.collection('users').doc(existingIndividualUid).set({
      userId: existingIndividualUid,
      firebaseUid: existingIndividualUid,
      name: 'Verified Citizen',
      email: 'citizen402@obms.test',
      phone: '+919876500402',
      role: 'USER',
      isActive: true,
      isVerified: true,
      tokenVersion: 0,
      createdAt: now,
      updatedAt: now
    });
    existingIndividualToken = generateToken({
      id: existingIndividualUid,
      email: 'citizen402@obms.test',
      role: 'USER',
      tokenVersion: 0
    });
  });

  it('rejects personal donor fields (bloodGroup, dateOfBirth, gender) and missing designation for institutional representative registration', async () => {
    // 1. Blood group supplied with HOSPITAL_REPRESENTATIVE -> 400
    const withBloodGroup = await request(app).post('/api/auth/register').send({
      name: 'Dr. Aarav Mehta',
      email: 'rep.hosp1@obms.test',
      phone: '+919811122233',
      password: 'Password@123',
      designation: 'Medical Superintendent',
      registrationIntent: 'HOSPITAL_REPRESENTATIVE',
      bloodGroup: 'O+'
    });
    assert.strictEqual(withBloodGroup.status, 400);

    // 2. DOB or gender supplied with BLOOD_BANK_REPRESENTATIVE -> 400
    const withDobGender = await request(app).post('/api/auth/register').send({
      name: 'Dr.Kavita Rao',
      email: 'rep.bank1@obms.test',
      phone: '+919811122234',
      password: 'Password@123',
      designation: 'Blood Bank Director',
      registrationIntent: 'BLOOD_BANK_REPRESENTATIVE',
      dateOfBirth: '1988-05-10',
      gender: 'FEMALE'
    });
    assert.strictEqual(withDobGender.status, 400);

    // 3. Missing designation on institutional representative -> 400
    const noDesignation = await request(app).post('/api/auth/register').send({
      name: 'Dr. Samira Sen',
      email: 'rep.hosp2@obms.test',
      phone: '+919811122235',
      password: 'Password@123',
      registrationIntent: 'HOSPITAL_REPRESENTATIVE'
    });
    assert.strictEqual(noDesignation.status, 400);

    // 4. Direct service enforcement (if validator bypassed) also rejects personal donor fields
    await assert.rejects(
      () =>
        authService.syncFirebaseAuthUser({
          uid: 'inst_bypass_check_1',
          email: 'bypass@obms.test',
          emailVerified: true,
          name: 'Dr. Bypass',
          phone: '+919811122236',
          designation: 'Medical Lead',
          registrationIntent: 'BLOOD_BANK_REPRESENTATIVE',
          bloodGroup: 'A+'
        }),
      (err) => err.statusCode === 400
    );
  });

  it('creates institutional representative account as non-privileged USER without creating any donor record', async () => {
    const res = await request(app).post('/api/auth/register').send({
      name: 'Dr. Rohan Deshmukh',
      email: 'dr.deshmukh@hospital.org',
      phone: '+919822233344',
      password: 'Password@123',
      designation: 'Chief Transfusion Officer',
      registrationIntent: 'HOSPITAL_REPRESENTATIVE'
    });

    assert.strictEqual(res.status, 201);
    const createdUser = res.body.data.user;
    assert.strictEqual(createdUser.role, 'USER');

    const userDoc = (await db.collection('users').doc(createdUser.id).get()).data();
    assert.strictEqual(userDoc.registrationIntent, 'HOSPITAL_REPRESENTATIVE');
    assert.strictEqual(userDoc.designation, 'Chief Transfusion Officer');
    assert.strictEqual(userDoc.bloodGroup, null);
    assert.strictEqual(userDoc.dateOfBirth, null);
    assert.strictEqual(userDoc.gender, null);

    // Must NEVER create a donor profile automatically
    const donorDoc = await db.collection('donors').doc(createdUser.id).get();
    assert.strictEqual(donorDoc.exists, false);

    // Self-escalation to HOSPITAL via registration still rejected (403)
    const escRes = await request(app).post('/api/auth/register').send({
      name: 'Rogue Hosp',
      email: 'rogue.hosp@hospital.org',
      phone: '+919822233399',
      password: 'Password@123',
      role: 'HOSPITAL',
      designation: 'Director',
      registrationIntent: 'HOSPITAL_REPRESENTATIVE'
    });
    assert.strictEqual(escRes.status, 403);
  });

  it('validates hospital vs blood bank facilitySubType, pincode, district and blood bank licence validity', async () => {
    // Mismatched facilitySubType (blood bank subtype sent for HOSPITAL -> 400)
    const mismatchType = await request(app)
      .post('/api/organizations/apply')
      .set('Authorization', `Bearer ${existingIndividualToken}`)
      .send({
        name: 'Mercy General Hospital',
        organizationType: 'HOSPITAL',
        facilitySubType: 'STANDALONE_CHARITABLE',
        city: 'Pune',
        district: 'Pune',
        state: 'Maharashtra',
        pincode: '411004',
        officialEmail: 'info@mercyhospital.org',
        phone: '+912025001122',
        licenseNumber: 'MH-CEA-2026-101',
        operatingHours: '24 Hours'
      });
    assert.strictEqual(mismatchType.status, 400);

    // Expired Blood Bank licence validity date -> 400
    const expiredLic = await request(app)
      .post('/api/organizations/apply')
      .set('Authorization', `Bearer ${existingIndividualToken}`)
      .send({
        name: 'Metro Blood Bank',
        organizationType: 'BLOOD_BANK',
        facilitySubType: 'COMPONENT_SEPARATION_CENTRE',
        city: 'Pune',
        district: 'Pune',
        state: 'Maharashtra',
        pincode: '411004',
        officialEmail: 'desk@metroblood.org',
        phone: '+912025002233',
        licenseNumber: 'MH-SBTC-2024-998',
        licenseValidUntil: '2022-01-15',
        operatingHours: '24 Hours'
      });
    assert.strictEqual(expiredLic.status, 400);

    // Valid Blood Bank institutional application saves all fields cleanly
    const validBank = await request(app)
      .post('/api/organizations/apply')
      .set('Authorization', `Bearer ${existingIndividualToken}`)
      .send({
        name: 'Sahyadri Component Blood Bank',
        organizationType: 'BLOOD_BANK',
        facilitySubType: 'COMPONENT_SEPARATION_CENTRE',
        street: '14 Karve Road',
        city: 'Pune',
        district: 'Pune',
        state: 'Maharashtra',
        pincode: '411004',
        officialEmail: 'sbtc@sahyadriblood.org',
        phone: '+912025003344',
        licenseNumber: 'MH-SBTC-2026-550',
        licenseValidUntil: '2030-12-31',
        registrationAuthority: 'Maharashtra SBTC / CDSCO',
        operatingHours: '24 Hours Emergency',
        authorizedContactName: 'Dr. Verified Citizen',
        authorizedContactTitle: 'Blood Bank Officer'
      });
    assert.strictEqual(validBank.status, 201);
    assert.strictEqual(validBank.body.data.facilitySubType, 'COMPONENT_SEPARATION_CENTRE');
    assert.strictEqual(validBank.body.data.district, 'Pune');
    assert.strictEqual(validBank.body.data.pincode, '411004');
    assert.strictEqual(validBank.body.data.licenseValidUntil, '2030-12-31');
    assert.strictEqual(validBank.body.data.status, 'PENDING_VERIFICATION');

    // Duplicate registration / licence number by another user is blocked with 409 Conflict
    const secondUid = 'ind_v402_2';
    const now = admin.firestore.Timestamp.now();
    await db.collection('users').doc(secondUid).set({
      userId: secondUid,
      name: 'Second Rep',
      email: 'secondrep@obms.test',
      phone: '+919876500403',
      role: 'USER',
      isActive: true,
      isVerified: true,
      tokenVersion: 0,
      createdAt: now,
      updatedAt: now
    });
    const secondToken = generateToken({ id: secondUid, email: 'secondrep@obms.test', role: 'USER', tokenVersion: 0 });

    const dupLicenseRes = await request(app)
      .post('/api/organizations/apply')
      .set('Authorization', `Bearer ${secondToken}`)
      .send({
        name: 'Clone Blood Bank',
        organizationType: 'BLOOD_BANK',
        facilitySubType: 'COMPONENT_SEPARATION_CENTRE',
        city: 'Pune',
        district: 'Pune',
        state: 'Maharashtra',
        pincode: '411004',
        officialEmail: 'other@cloneblood.org',
        phone: '+912025008899',
        licenseNumber: 'MH-SBTC-2026-550',
        licenseValidUntil: '2030-12-31',
        operatingHours: '24 Hours'
      });
    assert.strictEqual(dupLicenseRes.status, 409);

    const dupEmailRes = await request(app)
      .post('/api/organizations/apply')
      .set('Authorization', `Bearer ${secondToken}`)
      .send({
        name: 'Other Blood Bank',
        organizationType: 'BLOOD_BANK',
        facilitySubType: 'COMPONENT_SEPARATION_CENTRE',
        city: 'Pune',
        district: 'Pune',
        state: 'Maharashtra',
        pincode: '411004',
        officialEmail: 'sbtc@sahyadriblood.org',
        phone: '+912025008898',
        licenseNumber: 'MH-SBTC-2026-999',
        licenseValidUntil: '2030-12-31',
        operatingHours: '24 Hours'
      });
    assert.strictEqual(dupEmailRes.status, 409);
  });

  it('strips secrets and strictly binds institutional drafts to intended representative account (rejecting unintended users)', () => {
    const store = new Map();
    const origLocalStorage = global.localStorage;
    try {
      global.localStorage = {
        getItem: (k) => store.get(k) || null,
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k)
      };
      const authMod = require('../../Frontend/assets/js/auth.js');
      authMod.setPendingOrgApplicationDraft({
        organizationType: 'HOSPITAL',
        intendedAccountEmail: 'rep.a@hospital.org',
        password: 'SecretPassword123',
        confirmPassword: 'SecretPassword123',
        token: 'leaked_token',
        orgData: {
          name: 'City Hospital',
          password: 'NestedSecretPassword',
          licenseNumber: 'HOSP-101'
        }
      });

      const rawJson = store.get('obms_pending_org_application') || '';
      assert.strictEqual(rawJson.includes('SecretPassword123'), false);
      assert.strictEqual(rawJson.includes('NestedSecretPassword'), false);
      assert.strictEqual(rawJson.includes('leaked_token'), false);

      const loaded = authMod.getPendingOrgApplicationDraft();
      assert.strictEqual(loaded.orgData.name, 'City Hospital');
      assert.strictEqual(loaded.orgData.password, undefined);
      assert.strictEqual(loaded.password, undefined);

      // Matching representative binds cleanly; unintended account or unbound draft is rejected
      assert.strictEqual(authMod.isOrgDraftBoundToUser(loaded, { id: 'uA', email: 'rep.a@hospital.org' }), true);
      assert.strictEqual(authMod.isOrgDraftBoundToUser(loaded, { id: 'uB', email: 'other@gmail.com' }), false);
      assert.strictEqual(authMod.isOrgDraftBoundToUser({ orgData: { name: 'Unbound' } }, { id: 'uB', email: 'other@gmail.com' }), false);
    } finally {
      global.localStorage = origLocalStorage;
    }
  });

  it('uses only FontAwesome 6 Free icons, contains no UTF-8 mojibake, and serves ?v=4.0.2 assets cleanly', () => {
    const repoRoot = path.resolve(__dirname, '..', '..');
    const htmlFiles = [
      path.join(repoRoot, 'Frontend', 'index.html'),
      ...fs.readdirSync(path.join(repoRoot, 'Frontend', 'pages')).map((f) => path.join(repoRoot, 'Frontend', 'pages', f))
    ];

    for (const file of htmlFiles) {
      const html = fs.readFileSync(file, 'utf8');
      assert.strictEqual(/fa-user-heart|fa-shield-check|fa-circle-1/.test(html), false, `Found FA Pro icon in ${path.basename(file)}`);
      assert.strictEqual(/Ã¢â‚¬|â€”|â€“|â€¢/.test(html), false, `Found UTF-8 mojibake in ${path.basename(file)}`);
    }

    const regHtml = fs.readFileSync(path.join(repoRoot, 'Frontend', 'pages', 'register.html'), 'utf8');
    assert.match(regHtml, /id="individualRegistrationPanel"/);
    assert.match(regHtml, /id="institutionalRegistrationPanel"/);
    assert.match(regHtml, /id="instStep1Form"/);
    assert.match(regHtml, /id="instStep2Form"/);
    assert.match(regHtml, /id="instLicenseValidUntil"/);
    assert.match(regHtml, /id="instDistrict"/);
    assert.match(regHtml, /replaceState/);
  });
});
