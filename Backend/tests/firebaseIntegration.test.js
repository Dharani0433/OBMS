const { describe, it } = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const app = require('../src/app');
const { generateToken } = require('../src/utils/jwt');
const { testFirestoreConnection, admin, db } = require('../src/config/firebase');

describe('Firebase & Firestore Integration Suite', () => {

  const adminToken = generateToken({ id: 'usr_admin_1', email: 'admin@obms.org', role: 'ADMIN' });
  const donorToken = generateToken({ id: 'usr_donor_1', email: 'donor@obms.org', role: 'DONOR' });
  const recipientToken = generateToken({ id: 'usr_recip_1', email: 'recip@obms.org', role: 'RECIPIENT' });

  it('Firebase Admin SDK - successfully initialized with project obms-d42fd', () => {
    assert.ok(admin);
    assert.ok(db);
    assert.strictEqual(admin.apps.length > 0, true);
  });

  it('GET /api/health - returns 200 with service connection status', async () => {
    const res = await request(app).get('/api/health');
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.body.success, true);
    assert.ok(res.body.services);
    assert.ok(res.body.services.firestore);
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
