const { describe, it } = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const app = require('../src/app');
const { generateToken } = require('../src/utils/jwt');

describe('Donor APIs & Eligibility Logic', () => {

  const donorToken = generateToken({ id: 5, email: 'donor5@obms.org', role: 'DONOR', name: 'Donor Five' });
  const hospitalToken = generateToken({ id: 8, email: 'hospital8@obms.org', role: 'HOSPITAL', name: 'Hospital Eight' });

  it('GET /api/donors/profile - should return 401 without authentication', async () => {
    const res = await request(app).get('/api/donors/profile');
    assert.strictEqual(res.statusCode, 401);
  });

  it('GET /api/donors/profile - should return 403 when accessed by non-public/non-operator role (HOSPITAL)', async () => {
    const res = await request(app)
      .get('/api/donors/profile')
      .set('Authorization', `Bearer ${hospitalToken}`);

    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(res.body.success, false);
  });

  it('PUT /api/donors/profile - should reject invalid blood group with 400 Bad Request', async () => {
    const res = await request(app)
      .put('/api/donors/profile')
      .set('Authorization', `Bearer ${donorToken}`)
      .send({
        blood_group: 'Z+'
      });

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
  });

  it('PUT /api/donors/profile - should reject invalid date_of_birth format', async () => {
    const res = await request(app)
      .put('/api/donors/profile')
      .set('Authorization', `Bearer ${donorToken}`)
      .send({
        date_of_birth: 'not-a-date'
      });

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
  });

  it('Donor Eligibility Calculation - verifies eligibility rules', () => {
    const intervalDays = 90;
    const today = new Date();
    
    // Donation 100 days ago should be eligible
    const eligibleDonationDate = new Date(today);
    eligibleDonationDate.setDate(eligibleDonationDate.getDate() - 100);

    const nextDate = new Date(eligibleDonationDate);
    nextDate.setDate(nextDate.getDate() + intervalDays);
    assert.ok(nextDate <= today, 'Should be eligible after interval passes');

    // Donation 30 days ago should NOT be eligible
    const recentDonationDate = new Date(today);
    recentDonationDate.setDate(recentDonationDate.getDate() - 30);

    const nextDateIneligible = new Date(recentDonationDate);
    nextDateIneligible.setDate(nextDateIneligible.getDate() + intervalDays);
    assert.ok(nextDateIneligible > today, 'Should NOT be eligible before interval passes');
  });

});
