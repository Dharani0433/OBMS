const bloodRequestService = require('../services/bloodRequestService');
const { sendSuccess, sendCreated, sendForbidden } = require('../utils/response');
const { ROLES, isAuthorizedForBloodBank } = require('../middleware/roleMiddleware');

const createBloodRequest = async (req, res, next) => {
  try {
    let requesterId = req.body.requesterId || req.body.recipient_id;

    if (req.user.role === ROLES.RECIPIENT || req.user.role === ROLES.HOSPITAL) {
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

const getBloodRequests = async (req, res, next) => {
  try {
    const filters = { ...req.query };

    if (req.user.role === ROLES.RECIPIENT || req.user.role === ROLES.HOSPITAL) {
      filters.requesterId = String(req.user.id);
    } else if (req.user.role === ROLES.STAFF || req.user.role === ROLES.BLOOD_BANK) {
      if (!req.user.bloodBankId) {
        return sendForbidden(res, 'Staff account is not assigned to a blood bank.');
      }
      filters.bloodBankId = String(req.user.bloodBankId);
    }

    const requests = await bloodRequestService.getBloodRequests(filters);
    return sendSuccess(res, 'Blood requests retrieved successfully', requests);
  } catch (error) {
    next(error);
  }
};

const getBloodRequestById = async (req, res, next) => {
  try {
    const { id } = req.params;
    const request = await bloodRequestService.getBloodRequestById(id);

    if (req.user.role === ROLES.RECIPIENT || req.user.role === ROLES.HOSPITAL) {
      const userUid = String(req.user.id);
      if (String(request.requesterId) !== userUid && String(request.recipient_id) !== userUid) {
        return sendForbidden(res, 'You are not authorized to view this blood request');
      }
    } else if (req.user.role === ROLES.STAFF || req.user.role === ROLES.BLOOD_BANK) {
      if (!isAuthorizedForBloodBank(req.user, request.bloodBankId)) {
        return sendForbidden(res, 'You are not authorized to view requests for this blood bank');
      }
    }

    return sendSuccess(res, 'Blood request details retrieved successfully', request);
  } catch (error) {
    next(error);
  }
};

const updateBloodRequest = async (req, res, next) => {
  try {
    const { id } = req.params;
    const updated = await bloodRequestService.updateBloodRequest(id, req.body, req.user);
    return sendSuccess(res, 'Blood request updated successfully', updated);
  } catch (error) {
    next(error);
  }
};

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
