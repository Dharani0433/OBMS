const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');

process.env.NODE_ENV = 'test';
process.env.DB_MODE = 'mock';
process.env.JWT_SECRET = 'obms_test_secret_32_characters_minimum_valid_key';

const app = require('../src/app');
const { db } = require('../src/config/firebase');
const otpService = require('../src/services/otpService');
const emailService = require('../src/services/emailService');
const {
  applyAuthPersistence,
  getRememberPreference,
  validateReturnUrl,
  getToken,
  setToken
} = require('../../Frontend/assets/js/auth.js');

const createMockWebStorage = () => {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear()
  };
};

test.describe('OBMS 3.0 OTP Verification, Email Adapter & UI Design Invariants', () => {
  const originalEmailProvider = process.env.EMAIL_PROVIDER;

  test.beforeEach(() => {
    emailService.clearCapturedEmails();
    emailService.setTestEmailFailure(false);
    delete process.env.EMAIL_PROVIDER;
    delete process.env.RESEND_API_KEY;
    delete process.env.EMAIL_FROM;
  });

  test.after(() => {
    if (originalEmailProvider !== undefined) {
      process.env.EMAIL_PROVIDER = originalEmailProvider;
    } else {
      delete process.env.EMAIL_PROVIDER;
    }
    emailService.clearCapturedEmails();
    emailService.setTestEmailFailure(false);
  });

  test('Fail-closed: unconfigured email provider returns 503 and exposes emailOtpEnabled: false', async () => {
    const cfgRes = await request(app).get('/api/auth/config');
    assert.strictEqual(cfgRes.status, 200);
    assert.strictEqual(cfgRes.body.data.emailOtpEnabled, false);
    assert.strictEqual(cfgRes.body.data.emailVerificationMode, 'firebase-link');

    // Also prove production rejects test-capture strictly
    const prodResolved = emailService.resolveEmailProviderConfig({
      NODE_ENV: 'production',
      EMAIL_PROVIDER: 'test-capture'
    });
    assert.strictEqual(prodResolved.configured, false);
    assert.strictEqual(prodResolved.provider, 'unconfigured');

    // Register a donor and attempt OTP send without provider config
    const email = `otp.unconf.${Date.now()}@obms.test`;
    const reg = await request(app).post('/api/auth/register').send({
      name: 'OTP Unconfigured User',
      email,
      phone: '+91 9811112233',
      password: 'Password@123',
      role: 'DONOR',
      bloodGroup: 'O+'
    });
    assert.strictEqual(reg.status, 201);
    const token = reg.body.data.token;

    const sendRes = await request(app)
      .post('/api/auth/otp/send')
      .set('Authorization', `Bearer ${token}`)
      .send({});
    assert.strictEqual(sendRes.status, 503);
    assert.strictEqual(sendRes.body.code, 'EMAIL_DELIVERY_NOT_CONFIGURED');
    assert.strictEqual(emailService.getCapturedEmails().length, 0);
  });

  test('Full 6-digit OTP lifecycle: send, verify, replay prevention, and zero plaintext exposure', async () => {
    process.env.EMAIL_PROVIDER = 'test-capture';
    const email = `otp.valid.${Date.now()}@obms.test`;
    const reg = await request(app).post('/api/auth/register').send({
      name: 'OTP Happy Path',
      email,
      phone: '+91 9822223344',
      password: 'Password@123',
      role: 'DONOR',
      bloodGroup: 'A+'
    });
    assert.strictEqual(reg.status, 201);
    const token = reg.body.data.token;

    const sendRes = await request(app)
      .post('/api/auth/otp/send')
      .set('Authorization', `Bearer ${token}`)
      .send({});
    assert.strictEqual(sendRes.status, 200);
    assert.ok(sendRes.body.data.challengeId);
    assert.strictEqual(sendRes.body.data.otpCode, undefined);
    assert.strictEqual(JSON.stringify(sendRes.body).includes('000000'), false);

    const captured = emailService.getCapturedEmails();
    assert.strictEqual(captured.length, 1);
    assert.strictEqual(captured[0].to, email);
    assert.match(captured[0].otpCode, /^\d{6}$/);
    // API response must NOT contain the OTP
    assert.strictEqual(JSON.stringify(sendRes.body).includes(captured[0].otpCode), false);

    // Wrong format rejected (400)
    const badFmtRes = await request(app)
      .post('/api/auth/otp/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({ code: '12AB' });
    assert.strictEqual(badFmtRes.status, 400);

    // Verify valid OTP
    const verifyRes = await request(app)
      .post('/api/auth/otp/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({ code: captured[0].otpCode });
    assert.strictEqual(verifyRes.status, 200);
    assert.strictEqual(verifyRes.body.data.verified, true);
    assert.strictEqual(verifyRes.body.data.user.emailVerified, true);

    // Replay same OTP must fail with 400
    const replayRes = await request(app)
      .post('/api/auth/otp/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({ code: captured[0].otpCode });
    assert.strictEqual(replayRes.status, 400);
  });

  test('OTP enforces cooldown, max attempts lockout, expiry, previous code invalidation, and concurrency safety', async () => {
    process.env.EMAIL_PROVIDER = 'test-capture';
    const uid = `usr_otp_${Date.now()}`;
    const email = `otp.sec.${Date.now()}@obms.test`;
    await db.collection('users').doc(uid).set({
      id: uid,
      userId: uid,
      name: 'OTP Security Subject',
      email,
      role: 'DONOR',
      isActive: true,
      emailVerified: false
    });

    const t0 = 1_750_000_000_000;
    const first = await otpService.sendVerificationOtp({ userId: uid, email, emailVerified: false }, { nowMs: t0 });
    assert.ok(first.challengeId);
    const code1 = emailService.getCapturedEmails()[0].otpCode;

    // 1. Cooldown enforced within 60s
    await assert.rejects(
      otpService.sendVerificationOtp({ userId: uid, email, emailVerified: false }, { nowMs: t0 + 10_000 }),
      (err) => err.statusCode === 429 && err.code === 'OTP_RESEND_COOLDOWN'
    );

    // 2. Resend after 60s invalidates previous OTP
    await otpService.sendVerificationOtp({ userId: uid, email, emailVerified: false }, { nowMs: t0 + 61_000 });
    const code2 = emailService.getCapturedEmails()[1].otpCode;
    await assert.rejects(
      otpService.verifyEmailOtp({ userId: uid, email }, code1 === code2 ? '999999' : code1, { nowMs: t0 + 62_000 }),
      (err) => err.statusCode === 400
    );

    // 3. Remaining 4 failed guesses lock challenge (attempt #1 already consumed above by code1)
    const wrongGuess = code2 === '000000' ? '111111' : '000000';
    for (let i = 2; i <= 4; i++) {
      await assert.rejects(
        otpService.verifyEmailOtp({ userId: uid, email }, wrongGuess, { nowMs: t0 + 65_000 + i }),
        (err) => err.statusCode === 400 && err.attemptsRemaining === 5 - i
      );
    }
    await assert.rejects(
      otpService.verifyEmailOtp({ userId: uid, email }, wrongGuess, { nowMs: t0 + 66_000 }),
      (err) => err.statusCode === 429 && err.code === 'OTP_MAX_ATTEMPTS'
    );

    // Even valid code cannot bypass after max attempts lock
    await assert.rejects(
      otpService.verifyEmailOtp({ userId: uid, email }, code2, { nowMs: t0 + 66_500 }),
      (err) => err.statusCode === 429 && err.code === 'OTP_MAX_ATTEMPTS'
    );

    // 4. Reissue after cooldown + test expiry
    await otpService.sendVerificationOtp({ userId: uid, email, emailVerified: false }, { nowMs: t0 + 130_000, expiryMs: 1000 });
    const code3 = emailService.getCapturedEmails()[2].otpCode;
    await assert.rejects(
      otpService.verifyEmailOtp({ userId: uid, email }, code3, { nowMs: t0 + 135_000 }),
      (err) => err.statusCode === 400 && err.code === 'OTP_EXPIRED'
    );

    // 5. Reissue fresh code & race two concurrent verify requests -> exactly ONE succeeds
    await otpService.sendVerificationOtp({ userId: uid, email, emailVerified: false }, { nowMs: t0 + 200_000 });
    const code4 = emailService.getCapturedEmails()[3].otpCode;
    const race = await Promise.allSettled([
      otpService.verifyEmailOtp({ userId: uid, email }, code4, { nowMs: t0 + 201_000 }),
      otpService.verifyEmailOtp({ userId: uid, email }, code4, { nowMs: t0 + 201_000 })
    ]);
    const fulfilledCount = race.filter((r) => r.status === 'fulfilled').length;
    const rejectedCount = race.filter((r) => r.status === 'rejected').length;
    assert.strictEqual(fulfilledCount, 1);
    assert.strictEqual(rejectedCount, 1);
  });

  test('Email transport failure resets cooldown cleanly and returns 502 without trapping user', async () => {
    process.env.EMAIL_PROVIDER = 'test-capture';
    const uid = `usr_fail_${Date.now()}`;
    const email = `otp.fail.${Date.now()}@obms.test`;
    await db.collection('users').doc(uid).set({
      id: uid,
      userId: uid,
      name: 'Transport Fail Test',
      email,
      role: 'RECIPIENT',
      isActive: true,
      emailVerified: false
    });

    emailService.setTestEmailFailure(true);
    await assert.rejects(
      otpService.sendVerificationOtp({ userId: uid, email, emailVerified: false }),
      (err) => err.statusCode === 502 && err.code === 'EMAIL_DELIVERY_FAILED'
    );

    // Immediately retry once transport recovers (must NOT be trapped in 60s cooldown)
    emailService.setTestEmailFailure(false);
    const recovered = await otpService.sendVerificationOtp({ userId: uid, email, emailVerified: false });
    assert.ok(recovered.challengeId);
  });

  test('Frontend Remember Me persistence switching & verify-email.html returnUrl exclusion', async () => {
    global.localStorage = createMockWebStorage();
    global.sessionStorage = createMockWebStorage();

    await applyAuthPersistence(false);
    assert.strictEqual(getRememberPreference(), false);
    setToken('session_only_tok');
    assert.strictEqual(global.sessionStorage.getItem('obms_token'), 'session_only_tok');
    assert.strictEqual(global.localStorage.getItem('obms_token'), null);
    assert.strictEqual(getToken(), 'session_only_tok');

    await applyAuthPersistence(true);
    setToken('persisted_tok');
    assert.strictEqual(global.localStorage.getItem('obms_token'), 'persisted_tok');
    assert.strictEqual(global.sessionStorage.getItem('obms_token'), null);

    // verify-email.html must not be accepted as a returnUrl portal destination
    assert.strictEqual(validateReturnUrl('/pages/verify-email.html', 'DONOR', 'https://obms-d42fd.web.app'), null);

    delete global.localStorage;
    delete global.sessionStorage;
  });

  test('Frontend OBMS 3.2 blood-red design tokens, opaque global modal styles, light dashboard & landing layout checks', () => {
    const styleCss = fs.readFileSync(path.resolve(__dirname, '../../Frontend/assets/css/style.css'), 'utf8');
    assert.strictEqual(styleCss.includes('#c8102e'), false, 'Legacy #c8102e hex must not remain in style.css');
    assert.strictEqual(styleCss.includes('#BE123C'), false, 'Pinkish crimson #BE123C must be replaced with true blood red #C1121F');
    assert.strictEqual(styleCss.includes('#0F766E'), false, 'Primary teal #0F766E must be removed');
    assert.ok(styleCss.includes('#C1121F') && styleCss.includes('#9B111E') && styleCss.includes('#FEF2F2'), 'Blood-red tokens (#C1121F, #9B111E, #FEF2F2) must be present');
    assert.ok(styleCss.includes('prefers-reduced-motion'), 'CSS must honor prefers-reduced-motion');
    assert.ok(styleCss.includes('.obms-modal-dialog') && styleCss.includes('.obms-modal'), 'Global opaque modal rules must cover both .obms-modal-dialog and .obms-modal');
    assert.ok(styleCss.includes('Plus Jakarta Sans'), 'Plus Jakarta Sans typography must be configured');

    const landingPage = fs.readFileSync(path.resolve(__dirname, '../../Frontend/index.html'), 'utf8');
    assert.ok(landingPage.indexOf('class="hero-section"') < landingPage.indexOf('id="platform-stats"'), 'Platform statistics must appear below hero section');
    assert.ok(landingPage.includes('hero-svg-artwork'), 'Original SVG hero artwork must be rendered');

    const dashboardPage = fs.readFileSync(path.resolve(__dirname, '../../Frontend/pages/dashboard.html'), 'utf8');
    assert.ok(dashboardPage.includes('dash-welcome-card') && dashboardPage.includes('dashWelcomeName'));
    assert.strictEqual(dashboardPage.includes('dashDonateBloodBtn'), false, 'Duplicate hero Donate Blood CTA must be removed from dashboard welcome card');

    const verifyPage = fs.readFileSync(path.resolve(__dirname, '../../Frontend/pages/verify-email.html'), 'utf8');
    assert.ok(verifyPage.includes('otpDigit0') && verifyPage.includes('otpVerifyForm'));

    const registerPage = fs.readFileSync(path.resolve(__dirname, '../../Frontend/pages/register.html'), 'utf8');
    assert.strictEqual(registerPage.includes('setTimeout'), false, 'register.html must not contain artificial redirect delays');
    assert.strictEqual(registerPage.includes('name="role"'), false, 'Unified register.html must not impose Donor vs Recipient split');
  });

  test('Unified USER role registration does not auto-create donor profile and allows both blood requests & post-onboarding appointments', async () => {
    const email = `unified.user.${Date.now()}@obms.test`;
    const reg = await request(app).post('/api/auth/register').send({
      name: 'Unified Citizen',
      email,
      phone: '+91 9844400112',
      password: 'Password@123'
    });
    assert.strictEqual(reg.status, 201);
    assert.strictEqual(reg.body.data.user.role, 'USER');
    const userId = reg.body.data.user.id;
    const token = reg.body.data.token;

    // Donor doc must NOT be auto-created for general signup
    const donorSnapBefore = await db.collection('donors').doc(userId).get();
    assert.strictEqual(donorSnapBefore.exists, false);

    // Seed verified blood bank for end-to-end appointment/request check
    await db.collection('bloodBanks').doc('bank_unified_test').set({
      id: 'bank_unified_test',
      name: 'Unified Verified Bank',
      city: 'Mumbai',
      isVerified: true,
      isActive: true,
      operatingStatus: 'OPEN'
    });

    // Request blood immediately without donor onboarding
    const today = new Date().toISOString().split('T')[0];
    const reqRes = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${token}`)
      .send({
        bloodGroup: 'A+',
        componentType: 'Whole Blood',
        units_required: 1,
        bloodBankId: 'bank_unified_test',
        hospital: 'KEM Hospital',
        location: 'Mumbai',
        required_date: today,
        urgency: 'HIGH'
      });
    assert.strictEqual(reqRes.status, 201);

    // Direct booking rejected before completing donor profile
    const tomorrow = new Date(Date.now() + 86400000).toISOString().split('T')[0];
    const blockedBook = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${token}`)
      .send({ bloodBankId: 'bank_unified_test', appointmentDate: tomorrow, appointmentTime: '09:30' });
    assert.strictEqual(blockedBook.status, 400);

    // Complete donor onboarding (clinical fields must remain protected)
    const clinicalTamper = await request(app)
      .put('/api/donors/profile')
      .set('Authorization', `Bearer ${token}`)
      .send({ bloodGroup: 'O+', isEligible: true });
    assert.strictEqual(clinicalTamper.status, 403);

    const onboardRes = await request(app)
      .put('/api/donors/profile')
      .set('Authorization', `Bearer ${token}`)
      .send({ bloodGroup: 'O+', weightKg: 66, city: 'Mumbai' });
    assert.strictEqual(onboardRes.status, 200);
    assert.strictEqual(onboardRes.body.data.donorProfileCompleted, true);

    // Now booking succeeds on same unified account alongside blood request
    const apptRes = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${token}`)
      .send({ bloodBankId: 'bank_unified_test', appointmentDate: tomorrow, appointmentTime: '09:30' });
    assert.strictEqual(apptRes.status, 201);

    // Unified user cannot access admin or escalate role
    const adminForbidden = await request(app).get('/api/admin/stats').set('Authorization', `Bearer ${token}`);
    assert.strictEqual(adminForbidden.status, 403);
    const escForbidden = await request(app).put('/api/users/profile').set('Authorization', `Bearer ${token}`).send({ role: 'ADMIN' });
    assert.strictEqual(escForbidden.status >= 400, true);
  });

  test('OTP partial-failure recovery holds Firestore unverified until Firebase Auth sync succeeds', async () => {
    process.env.EMAIL_PROVIDER = 'test-capture';
    const uid = `usr_sync_rec_${Date.now()}`;
    const email = `otp.sync.${Date.now()}@obms.test`;
    await db.collection('users').doc(uid).set({
      id: uid,
      userId: uid,
      name: 'Partial Sync Subject',
      email,
      role: 'USER',
      isActive: true,
      isVerified: false,
      emailVerified: false
    });

    await otpService.sendVerificationOtp({ userId: uid, email, emailVerified: false });
    const otpCode = emailService.getCapturedEmails().find((m) => m.to === email).otpCode;

    // Simulate Firebase Auth failure during OTP completion
    await assert.rejects(
      otpService.verifyEmailOtp(
        { userId: uid, email },
        otpCode,
        { updateAuthUser: async () => { throw new Error('Simulated Firebase transient failure'); } }
      ),
      (err) => err.statusCode === 503 && err.code === 'OTP_AUTH_SYNC_PENDING'
    );

    // User in Firestore MUST still remain unverified
    const userAfterFail = (await db.collection('users').doc(uid).get()).data();
    assert.strictEqual(userAfterFail.emailVerified, false);
    assert.strictEqual(userAfterFail.isVerified, false);

    // Unauthorized wrong user UID cannot trigger recovery sync for this email
    await assert.rejects(
      otpService.retryPendingOtpSync({ userId: 'usr_attacker', email }),
      (err) => err.statusCode === 400
    );

    // Same user recovers cleanly once Firebase Auth succeeds
    const recovered = await otpService.retryPendingOtpSync(
      { userId: uid, email },
      { updateAuthUser: async () => ({ uid }) }
    );
    assert.strictEqual(recovered.verified, true);
    const userAfterRecover = (await db.collection('users').doc(uid).get()).data();
    assert.strictEqual(userAfterRecover.emailVerified, true);
    assert.strictEqual(userAfterRecover.isVerified, true);
  });
});
