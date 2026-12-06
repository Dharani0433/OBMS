const { describe, it } = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const app = require('../src/app');
const { generateToken } = require('../src/utils/jwt');
const { admin, db, getDatabaseMode, hasConfiguredCredentials } = require('../src/config/firebase');

describe('Firebase & Firestore Integration Suite', () => {
  const adminToken = generateToken({ id: 'usr_admin_1', email: 'admin@obms.org', role: 'ADMIN' });
  const donorToken = generateToken({ id: 'usr_donor_1', email: 'donor@obms.org', role: 'DONOR' });
  const recipientToken = generateToken({ id: 'usr_recip_1', email: 'recip@obms.org', role: 'RECIPIENT' });

  it('Database Mode - initializes isolated mock database in test mode without live Firebase connection', () => {
    assert.ok(admin);
    assert.ok(db);
    assert.strictEqual(getDatabaseMode(), 'mock');
    assert.strictEqual(hasConfiguredCredentials(), false);
    assert.strictEqual(admin.apps.length, 0);
  });

  it('GET /api/health - returns 200 with accurate mock databaseMode and firestore status', async () => {
    const res = await request(app).get('/api/health');
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.success, true);
    assert.ok(res.body.services);
    assert.strictEqual(res.body.services.databaseMode, 'mock');
    assert.strictEqual(res.body.services.firestore, 'mock');
    assert.notStrictEqual(res.body.services.firestore, 'connected');
  });

  it('POST /api/blood-banks - validates required fields for admin', async () => {
    const res = await request(app)
      .post('/api/blood-banks')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
  });

  it('POST /api/blood-banks - rejects unauthorized non-admin user with 403', async () => {
    const res = await request(app)
      .post('/api/blood-banks')
      .set('Authorization', `Bearer ${donorToken}`)
      .send({
        name: 'Unauthorized Bank',
        city: 'Mumbai',
        phone: '1234567890'
      });

    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(res.body.success, false);
  });

  it('GET /api/appointments - rejects unauthenticated access with 401', async () => {
    const res = await request(app).get('/api/appointments');
    assert.strictEqual(res.statusCode, 401);
    assert.strictEqual(res.body.success, false);
  });

  it('POST /api/appointments - rejects appointment creation with missing fields', async () => {
    const res = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${donorToken}`)
      .send({
        bloodBankId: 'bank-1'
      });

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
  });

  it('GET /api/notifications - rejects unauthenticated access with 401', async () => {
    const res = await request(app).get('/api/notifications');
    assert.strictEqual(res.statusCode, 401);
    assert.strictEqual(res.body.success, false);
  });

  it('GET /api/admin/dashboard - rejects non-admin caller with 403', async () => {
    const res = await request(app)
      .get('/api/admin/dashboard')
      .set('Authorization', `Bearer ${recipientToken}`);

    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(res.body.success, false);
  });
});
