const { describe, it } = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const app = require('../src/app');
const { generateToken, verifyToken } = require('../src/utils/jwt');

describe('Authentication & System APIs', () => {

  it('GET /api/health - should return 200 and system running message', async () => {
    const res = await request(app).get('/api/health');
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.message, 'OBMS API is running');
  });

  it('POST /api/auth/register - should return 400 when required fields are missing', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({});

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
    assert.ok(Array.isArray(res.body.errors));
    assert.ok(res.body.errors.length > 0);
  });

  it('POST /api/auth/register - should return 400 for invalid email format', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'John Doe',
        email: 'invalid-email-format',
        phone: '9876543210',
        password: 'Password123',
        role: 'DONOR'
      });

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
    const emailError = res.body.errors.find(e => e.field === 'email');
    assert.ok(emailError);
  });

  it('POST /api/auth/register - should return 400 for password less than 6 characters', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'John Doe',
        email: 'test@example.com',
        phone: '9876543210',
        password: '123',
        role: 'DONOR'
      });

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
    const passwordError = res.body.errors.find(e => e.field === 'password');
    assert.ok(passwordError);
  });

  it('POST /api/auth/register - should return 400 for invalid role', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'John Doe',
        email: 'test@example.com',
        phone: '9876543210',
        password: 'Password123',
        role: 'INVALID_ROLE'
      });

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
  });

  it('POST /api/auth/login - should return 400 when email or password is missing', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'test@example.com' });

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
  });

  it('GET /api/auth/profile - should return 401 when no token is provided', async () => {
    const res = await request(app).get('/api/auth/profile');
    assert.strictEqual(res.statusCode, 401);
    assert.strictEqual(res.body.success, false);
  });

  it('GET /api/auth/profile - should return 401 when invalid token is provided', async () => {
    const res = await request(app)
      .get('/api/auth/profile')
      .set('Authorization', 'Bearer invalid_mock_token_123');

    assert.strictEqual(res.statusCode, 401);
    assert.strictEqual(res.body.success, false);
  });

  it('JWT Utility - should generate and accurately decode a valid token', () => {
    const payload = { id: 99, email: 'test@obms.org', role: 'DONOR', name: 'Tester' };
    const token = generateToken(payload);
    assert.ok(typeof token === 'string');

    const decoded = verifyToken(token);
    assert.strictEqual(decoded.id, payload.id);
    assert.strictEqual(decoded.email, payload.email);
    assert.strictEqual(decoded.role, payload.role);
  });

  it('Role Authorization - should reject unauthorized role with 403 Forbidden', async () => {
    const donorToken = generateToken({ id: 10, email: 'donor@test.com', role: 'DONOR' });

    // Admin dashboard requires ADMIN role
    const res = await request(app)
      .get('/api/admin/dashboard')
      .set('Authorization', `Bearer ${donorToken}`);

    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(res.body.success, false);
    assert.ok(res.body.message.includes('not authorized'));
  });

  it('POST /api/auth/register - successfully registers a new donor user', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Suresh Raina',
        email: 'suresh.raina@example.com',
        phone: '+91 98765 22222',
        password: 'Password123',
        role: 'DONOR',
        bloodGroup: 'B+'
      });

    assert.strictEqual(res.statusCode, 201);
    assert.strictEqual(res.body.success, true);
    assert.ok(res.body.data.token);
    assert.strictEqual(res.body.data.user.email, 'suresh.raina@example.com');
    assert.strictEqual(res.body.data.user.role, 'DONOR');
  });

  it('POST /api/auth/login - successfully logs in an existing user with valid credentials', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({
        email: 'donor@obms.org',
        password: 'TestPass@123'
      });

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.success, true);
    assert.ok(res.body.data.token);
    assert.strictEqual(res.body.data.user.role, 'DONOR');
  });

});

describe('Frontend returnUrl Open-Redirect Security Validation', () => {
  const obmsAuth = require('../../Frontend/assets/js/auth');
  const ORIGIN = 'http://localhost:5500';

  it('accepts valid internal OBMS URLs and preserves query parameters and fragments as absolute same-origin URLs', () => {
    assert.strictEqual(
      obmsAuth.validateReturnUrl('/', 'DONOR', ORIGIN),
      `${ORIGIN}/`
    );
    assert.strictEqual(
      obmsAuth.validateReturnUrl('/index.html?from=hero#stats', 'DONOR', ORIGIN),
      `${ORIGIN}/index.html?from=hero#stats`
    );
    assert.strictEqual(
      obmsAuth.validateReturnUrl('/pages/donor.html', 'DONOR', ORIGIN),
      `${ORIGIN}/pages/donor.html`
    );
    assert.strictEqual(
      obmsAuth.validateReturnUrl('/pages/donor.html?tab=appointments&blood=O%2B#upcoming', 'DONOR', ORIGIN),
      `${ORIGIN}/pages/donor.html?tab=appointments&blood=O%2B#upcoming`
    );
    assert.strictEqual(
      obmsAuth.validateReturnUrl(`${ORIGIN}/pages/inventory.html?city=Mumbai#results`, 'RECIPIENT', ORIGIN),
      `${ORIGIN}/pages/inventory.html?city=Mumbai#results`
    );
    assert.strictEqual(
      obmsAuth.validateReturnUrl('/pages/admin.html?view=audit-logs#latest', 'ADMIN', ORIGIN),
      `${ORIGIN}/pages/admin.html?view=audit-logs#latest`
    );
  });

  it('rejects external URLs and protocol-relative URLs', () => {
    const vectors = [
      'https://evil.com/pages/donor.html',
      'http://evil.com/',
      'https://localhost:5500@evil.com/pages/donor.html',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      '//evil.com',
      '//evil.com/pages/donor.html',
      '//localhost:5500/pages/donor.html',
      '///evil.com',
      '////evil.com/pages/donor.html'
    ];
    for (const v of vectors) {
      assert.strictEqual(obmsAuth.validateReturnUrl(v, 'ADMIN', ORIGIN), null, `Expected rejection for ${v}`);
      assert.strictEqual(
        obmsAuth.resolveRedirectDestination('ADMIN', v, ORIGIN),
        `${ORIGIN}/pages/admin.html`
      );
    }
  });

  it('rejects backslash, ASCII control-character, and whitespace-based bypasses', () => {
    const vectors = [
      '/\\evil.com',
      '/\\\\evil.com',
      '\\/evil.com',
      '\\evil.com',
      '\\\\evil.com',
      '/pages\\donor.html',
      '/\t/evil.com',
      '/\n/evil.com',
      '/\r/evil.com',
      '/\t\\evil.com',
      '/\x00/evil.com',
      '/pages/donor.html?tab=\t1',
      '/pages/donor.html?tab=%09',
      '/pages/donor.html?tab=%0a',
      '/pages/donor.html?tab=%0d%0a',
      ' /pages/donor.html',
      '/pages/donor.html ',
      '\t/pages/donor.html',
      '/pages/\u00a0donor.html'
    ];
    for (const v of vectors) {
      assert.strictEqual(obmsAuth.validateReturnUrl(v, 'ADMIN', ORIGIN), null, `Expected rejection for ${JSON.stringify(v)}`);
    }
  });

  it('rejects percent-encoded path tricks, repeatedly encoded malicious inputs, and malformed URLs', () => {
    const vectors = [
      '%2Fpages%2Fdonor.html',
      '%2F%2Fevil.com',
      '%252F%252Fevil.com',
      '/%252F%252Fevil.com',
      '/pages/%2fdonor.html',
      '/pages/%64onor.html',
      '/pages/donor.html?next=%252F%252Fevil.com',
      '/pages/donor.html?next=%255cevil.com',
      '/pages/donor.html#%2509%252Fevil.com',
      '/pages/donor.html?bad=%ZZ',
      '/pages/donor.html?bad=%E0%A4%A',
      '/pages/donor.html?bad=\ufffd',
      'donor.html',
      'pages/donor.html',
      'http://[::1/pages/donor.html'
    ];
    for (const v of vectors) {
      assert.strictEqual(obmsAuth.validateReturnUrl(v, 'ADMIN', ORIGIN), null, `Expected rejection for ${v}`);
    }
  });

  it('rejects same-origin URLs containing unsafe double-slash paths, dot-segments, auth loops, or unknown routes', () => {
    const vectors = [
      `${ORIGIN}/pages//donor.html`,
      `${ORIGIN}//pages/donor.html`,
      `${ORIGIN}///pages/donor.html`,
      '/pages//donor.html',
      '/pages///donor.html',
      '/pages/../index.html',
      '/pages/./donor.html',
      '/pages/login.html',
      '/pages/register.html',
      '/pages/forgot-password.html',
      '/pages/index.html',
      '/assets/js/auth.js',
      '/api/admin/dashboard',
      '/unknown-page.html'
    ];
    for (const v of vectors) {
      assert.strictEqual(obmsAuth.validateReturnUrl(v, 'ADMIN', ORIGIN), null, `Expected rejection for ${v}`);
    }
  });

  it('enforces role authorization on returnUrl and falls back to the appropriate role dashboard', () => {
    assert.strictEqual(obmsAuth.validateReturnUrl('/pages/admin.html', 'DONOR', ORIGIN), null);
    assert.strictEqual(obmsAuth.validateReturnUrl('/pages/admin.html', 'STAFF', ORIGIN), null);
    assert.strictEqual(obmsAuth.validateReturnUrl('/pages/staff.html', 'RECIPIENT', ORIGIN), null);
    assert.strictEqual(obmsAuth.validateReturnUrl('/pages/donor.html', 'RECIPIENT', ORIGIN), null);
    assert.strictEqual(obmsAuth.validateReturnUrl('/pages/donor.html', null, ORIGIN), null);

    // Public destinations remain accessible across authenticated roles
    assert.strictEqual(
      obmsAuth.resolveRedirectDestination('RECIPIENT', '/pages/blood-banks.html?city=Pune', ORIGIN),
      `${ORIGIN}/pages/blood-banks.html?city=Pune`
    );

    // Missing/empty/unauthorized returnUrl falls back to each role's canonical dashboard
    assert.strictEqual(obmsAuth.resolveRedirectDestination('DONOR', '', ORIGIN), `${ORIGIN}/pages/donor.html`);
    assert.strictEqual(obmsAuth.resolveRedirectDestination('DONOR', null, ORIGIN), `${ORIGIN}/pages/donor.html`);
    assert.strictEqual(obmsAuth.resolveRedirectDestination('DONOR', '/pages/admin.html', ORIGIN), `${ORIGIN}/pages/donor.html`);
    assert.strictEqual(obmsAuth.resolveRedirectDestination('ADMIN', null, ORIGIN), `${ORIGIN}/pages/admin.html`);
    assert.strictEqual(obmsAuth.resolveRedirectDestination('STAFF', 'https://evil.com', ORIGIN), `${ORIGIN}/pages/staff.html`);
    assert.strictEqual(obmsAuth.resolveRedirectDestination('BLOOD_BANK', '//evil.com', ORIGIN), `${ORIGIN}/pages/staff.html`);
    assert.strictEqual(obmsAuth.resolveRedirectDestination('RECIPIENT', '/pages/staff.html', ORIGIN), `${ORIGIN}/pages/recipient.html`);
    assert.strictEqual(obmsAuth.resolveRedirectDestination('HOSPITAL', '/\\evil.com', ORIGIN), `${ORIGIN}/pages/recipient.html`);
    assert.strictEqual(obmsAuth.resolveRedirectDestination('UNKNOWN_ROLE', null, ORIGIN), `${ORIGIN}/pages/dashboard.html`);
  });
});
