const bloodRequestService = require('../services/bloodRequestService');
const { sendSuccess, sendCreated, sendForbidden, sendNotFound } = require('../utils/response');
const { query } = require('../config/database');

/**
 * Create a new blood request
 */
const createBloodRequest = async (req, res, next) => {
  try {
    let recipientId = req.body.recipient_id;

    // If caller is RECIPIENT, enforce their own account as recipient_id
    if (req.user.role === 'RECIPIENT') {
      const recipientRecord = await query('SELECT id FROM recipients WHERE user_id = ? LIMIT 1', [req.user.id]);
      recipientId = recipientRecord.length > 0 ? recipientRecord[0].id : req.user.id;
    } else if (!recipientId) {
      recipientId = req.user.id;
    }

    const newRequest = await bloodRequestService.createBloodRequest({
      ...req.body,
      recipient_id: recipientId
    });

    return sendCreated(res, 'Blood request created successfully', newRequest);
  } catch (error) {
    next(error);
  }
};

/**
 * Get all blood requests (recipients only see their own)
 */
const getBloodRequests = async (req, res, next) => {
  try {
    const filters = { ...req.query };

    // Recipients can only view their own requests
    if (req.user.role === 'RECIPIENT') {
      filters.recipientId = req.user.id;
    }

    const requests = await bloodRequestService.getBloodRequests(filters);
    return sendSuccess(res, 'Blood requests retrieved successfully', requests);
  } catch (error) {
    next(error);
  }
};

/**
 * Get a specific blood request by ID
 */
const getBloodRequestById = async (req, res, next) => {
  try {
    const { id } = req.params;
    const request = await bloodRequestService.getBloodRequestById(id);

    // If user is RECIPIENT, ensure it belongs to them
    if (req.user.role === 'RECIPIENT') {
      if (request.recipient_id !== req.user.id) {
        const recipientRows = await query('SELECT id FROM recipients WHERE user_id = ?', [req.user.id]);
        const userRecipId = recipientRows.length > 0 ? recipientRows[0].id : null;
        if (request.recipient_id !== userRecipId) {
          return sendForbidden(res, 'You are not authorized to view this blood request');
        }
      }
    }

    return sendSuccess(res, 'Blood request details retrieved successfully', request);
  } catch (error) {
    next(error);
  }
};

/**
 * Update blood request (status, units, notes)
 * Changing status to APPROVED/FULFILLED deducts inventory with row-locking transaction
 */
const updateBloodRequest = async (req, res, next) => {
  try {
    const { id } = req.params;

    // Normal recipients cannot approve/fulfill their own requests
    if (req.user.role === 'RECIPIENT' && (req.body.status === 'APPROVED' || req.body.status === 'FULFILLED')) {
      return sendForbidden(res, 'Recipients cannot approve or fulfill blood requests');
    }

    const updated = await bloodRequestService.updateBloodRequest(id, req.body);
    return sendSuccess(res, 'Blood request updated successfully', updated);
  } catch (error) {
    next(error);
  }
};

/**
 * Delete blood request
 */
const deleteBloodRequest = async (req, res, next) => {
  try {
    const { id } = req.params;
    await bloodRequestService.deleteBloodRequest(id, req.user);
    return sendSuccess(res, `Blood request with ID ${id} deleted successfully`);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  createBloodRequest,
  getBloodRequests,
  getBloodRequestById,
  updateBloodRequest,
  deleteBloodRequest
};
