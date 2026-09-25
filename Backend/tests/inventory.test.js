const { describe, it } = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const app = require('../src/app');
const { computeInventoryStatus } = require('../src/services/inventoryService');
const { generateToken } = require('../src/utils/jwt');

describe('Blood Inventory APIs & Business Logic', () => {

  const adminToken = generateToken({ id: 1, email: 'admin@obms.org', role: 'ADMIN' });
  const donorToken = generateToken({ id: 2, email: 'donor@obms.org', role: 'DONOR' });

  it('Status Computation - calculates EXPIRED when expiry is past', () => {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const dateStr = yesterday.toISOString().split('T')[0];

    const status = computeInventoryStatus(25, dateStr, 'AVAILABLE');
    assert.strictEqual(status, 'EXPIRED');
  });

  it('Status Computation - calculates OUT_OF_STOCK when units <= 0', () => {
    const future = new Date();
    future.setDate(future.getDate() + 30);
    const dateStr = future.toISOString().split('T')[0];

    const status = computeInventoryStatus(0, dateStr, 'AVAILABLE');
    assert.strictEqual(status, 'OUT_OF_STOCK');
  });

  it('Status Computation - calculates LOW when units < 10', () => {
    const future = new Date();
    future.setDate(future.getDate() + 30);
    const dateStr = future.toISOString().split('T')[0];

    const status = computeInventoryStatus(4, dateStr, 'AVAILABLE');
    assert.strictEqual(status, 'LOW');
  });

  it('Status Computation - calculates AVAILABLE when units >= 10 and not expired', () => {
    const future = new Date();
    future.setDate(future.getDate() + 30);
    const dateStr = future.toISOString().split('T')[0];

    const status = computeInventoryStatus(25, dateStr, 'AVAILABLE');
    assert.strictEqual(status, 'AVAILABLE');
  });

  it('POST /api/blood/inventory - rejects negative units with 400 Bad Request', async () => {
    const res = await request(app)
      .post('/api/blood/inventory')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        blood_group: 'O+',
        units_available: -5,
        blood_bank_id: 1
      });

    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.success, false);
  });

  it('POST /api/blood/inventory - blocks unauthorized roles with 403', async () => {
    const res = await request(app)
      .post('/api/blood/inventory')
      .set('Authorization', `Bearer ${donorToken}`)
      .send({
        blood_group: 'O+',
        units_available: 5,
        blood_bank_id: 1
      });

    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(res.body.success, false);
  });

});
