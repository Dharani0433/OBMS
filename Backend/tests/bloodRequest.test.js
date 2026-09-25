const { describe, it } = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const app = require('../src/app');
const { generateToken } = require('../src/utils/jwt');

describe('Blood Requests & Donations Validation Suite', () => {

  const recipientToken = generateToken({ id: 12, email: 'recip@obms.org', role: 'RECIPIENT' });
  const donorToken = generateToken({ id: 14, email: 'donor14@obms.org', role: 'DONOR' });

  it('POST /api/blood-requests - rejects request when units_required <= 0', async () => {
    const res = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${recipientToken}`)
      .send({
        blood_group: 'B+',
        units_required: 0,
        hospital: 'City Hospital',
        required_date: '2026-10-01'
      });

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
    const unitError = res.body.errors.find(e => e.field === 'units_required');
    assert.ok(unitError);
  });

  it('POST /api/blood-requests - rejects request when blood group is invalid', async () => {
    const res = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${recipientToken}`)
      .send({
        blood_group: 'XYZ',
        units_required: 2,
        hospital: 'City Hospital',
        required_date: '2026-10-01'
      });

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
    const bgError = res.body.errors.find(e => e.field === 'blood_group');
    assert.ok(bgError);
  });

  it('POST /api/blood-requests - rejects request when hospital is missing', async () => {
    const res = await request(app)
      .post('/api/blood-requests')
      .set('Authorization', `Bearer ${recipientToken}`)
      .send({
        blood_group: 'A+',
        units_required: 1,
        required_date: '2026-10-01'
      });

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
    const hospError = res.body.errors.find(e => e.field === 'hospital');
    assert.ok(hospError);
  });

  it('POST /api/donations - rejects donation with missing blood bank id', async () => {
    const res = await request(app)
      .post('/api/donations')
      .set('Authorization', `Bearer ${donorToken}`)
      .send({
        blood_group: 'O+',
        units: 1,
        donation_date: '2026-10-05'
      });

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
    const bankError = res.body.errors.find(e => e.field === 'blood_bank_id');
    assert.ok(bankError);
  });

  it('POST /api/donations - rejects donation with 0 or negative units', async () => {
    const res = await request(app)
      .post('/api/donations')
      .set('Authorization', `Bearer ${donorToken}`)
      .send({
        blood_bank_id: 1,
        blood_group: 'O+',
        units: 0,
        donation_date: '2026-10-05'
      });

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
    const unitsError = res.body.errors.find(e => e.field === 'units');
    assert.ok(unitsError);
  });

  it('POST /api/donations - rejects donation with invalid blood group', async () => {
    const res = await request(app)
      .post('/api/donations')
      .set('Authorization', `Bearer ${donorToken}`)
      .send({
        blood_bank_id: 1,
        blood_group: 'INVALID',
        units: 1,
        donation_date: '2026-10-05'
      });

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
  });

});
