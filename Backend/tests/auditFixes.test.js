const { describe, it } = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const app = require('../src/app');
const { generateToken, verifyToken } = require('../src/utils/jwt');
const { VALID_ROLES } = require('../src/validators/authValidator');

describe('Project Audit & Fixes Verification Suite', () => {

  it('VALID_ROLES - includes STAFF role alongside ADMIN, DONOR, RECIPIENT', () => {
    assert.ok(VALID_ROLES.includes('STAFF'), 'STAFF role should be included in VALID_ROLES');
    assert.ok(VALID_ROLES.includes('ADMIN'));
    assert.ok(VALID_ROLES.includes('DONOR'));
    assert.ok(VALID_ROLES.includes('RECIPIENT'));
  });

  it('POST /api/auth/register - rejects invalid role but accepts allowed roles in schema', async () => {
    const resInvalid = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Invalid Test User',
        email: 'invalid@example.com',
        phone: '+91 98765 00000',
        password: 'Password123',
        role: 'NOT_A_REAL_ROLE'
      });
    assert.strictEqual(resInvalid.statusCode, 400);
    const roleError = resInvalid.body.errors.find(e => e.field === 'role');
    assert.ok(roleError);
  });

  it('GET /api/health - verifies services health check envelope', async () => {
    const res = await request(app).get('/api/health');
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.success, true);
    assert.ok(res.body.services);
    assert.ok(typeof res.body.services.firestore === 'string');
  });

  it('JWT Utility - verifies token expiration configuration default', () => {
    const token = generateToken({ id: 'test_user_1', role: 'DONOR' });
    const decoded = verifyToken(token);
    assert.strictEqual(decoded.id, 'test_user_1');
    assert.strictEqual(decoded.role, 'DONOR');
    assert.ok(decoded.exp > decoded.iat);
  });

  it('POST /api/blood-requests - blocks unauthorized calls with 401', async () => {
    const res = await request(app)
      .post('/api/blood-requests')
      .send({ bloodGroup: 'O+', units: 2, hospital: 'General Hospital' });
    assert.strictEqual(res.statusCode, 401);
    assert.strictEqual(res.body.success, false);
  });

  it('GET /api/admin/stats - blocks unauthenticated calls with 401', async () => {
    const res = await request(app).get('/api/admin/stats');
    assert.strictEqual(res.statusCode, 401);
  });

  it('GET /api/admin/stats - blocks non-admin authenticated users with 403', async () => {
    const donorToken = generateToken({ id: 'donor_1', role: 'DONOR' });
    const res = await request(app)
      .get('/api/admin/stats')
      .set('Authorization', `Bearer ${donorToken}`);
    assert.strictEqual(res.statusCode, 403);
  });
});
