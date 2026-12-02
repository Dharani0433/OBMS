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