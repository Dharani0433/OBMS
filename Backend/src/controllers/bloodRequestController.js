const bloodRequestService = require('../services/bloodRequestService');
const { sendSuccess, sendCreated, sendForbidden, sendNotFound } = require('../utils/response');

/**
 * Create a new blood request
 */
const createBloodRequest = async (req, res, next) => {
  try {
    let requesterId = req.body.requesterId || req.body.recipient_id;

    // If caller is RECIPIENT, enforce their own account as requesterId
    if (req.user.role === 'RECIPIENT') {
      requesterId = String(req.user.id);
    } else if (!requesterId) {
      requesterId = String(req.user.id);
    }

    const newRequest = await bloodRequestService.createBloodRequest({
      ...req.body,
      requesterId: String(requesterId)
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
      filters.requesterId = String(req.user.id);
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
      const userUid = String(req.user.id);
      if (String(request.requesterId) !== userUid && String(request.recipient_id) !== userUid) {
        return sendForbidden(res, 'You are not authorized to view this blood request');
      }
    }

    return sendSuccess(res, 'Blood request details retrieved successfully', request);
  } catch (error) {
    next(error);
  }
};

/**
 * Update blood request (status, units, notes)
 * Changing status to APPROVED/FULFILLED deducts inventory with atomic Firestore transaction
 */
const updateBloodRequest = async (req, res, next) => {
  try {
    const { id } = req.params;
    const targetStatus = (req.body.status || req.body.requestStatus || '').toUpperCase();

    // Normal recipients cannot approve or fulfill requests
    if (req.user.role === 'RECIPIENT' && (targetStatus === 'APPROVED' || targetStatus === 'FULFILLED')) {
      return sendForbidden(res, 'Recipients cannot approve or fulfill blood requests');
    }

    const updated = await bloodRequestService.updateBloodRequest(id, req.body, req.user);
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
