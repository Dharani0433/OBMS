const bloodRequestService = require('../services/bloodRequestService');
const { sendSuccess, sendCreated, sendForbidden } = require('../utils/response');
const { ROLES, isPublicRole, isAuthorizedForBloodBank } = require('../middleware/roleMiddleware');

const canAccessRequestRecord = (user, request) => {
  if (!user || !request) return false;
  const role = String(user.role || '').toUpperCase();
  if (role === ROLES.ADMIN) return true;
  if (role === ROLES.STAFF || role === ROLES.BLOOD_BANK) {
    return isAuthorizedForBloodBank(user, request.bloodBankId);
  }
  const userUid = String(user.id);
  if (String(request.requesterId) === userUid || String(request.recipient_id) === userUid) {
    return true;
  }
  if (role === ROLES.HOSPITAL && user.organizationId && String(request.requesterOrgId || '') === String(user.organizationId)) {
    return true;
  }
  return false;
};

const createBloodRequest = async (req, res, next) => {
  try {
    let requesterId = req.body.requesterId || req.body.recipient_id;

    if (isPublicRole(req.user.role) || req.user.role === ROLES.HOSPITAL) {
      requesterId = String(req.user.id);
    } else if (!requesterId) {
      requesterId = String(req.user.id);
    }

    const newRequest = await bloodRequestService.createBloodRequest({
      ...req.body,
      requesterId: String(requesterId),
      requesterOrgId: req.user.role === ROLES.HOSPITAL ? req.user.organizationId || null : null,
      requesterOrgName: req.user.role === ROLES.HOSPITAL ? req.user.organizationName || null : null,
      requesterRole: req.user.role
    });

    return sendCreated(res, 'Blood request created successfully', newRequest);
  } catch (error) {
    next(error);
  }
};

const getBloodRequests = async (req, res, next) => {
  try {
    const filters = { ...req.query };

    if (isPublicRole(req.user.role)) {
      filters.requesterId = String(req.user.id);
    } else if (req.user.role === ROLES.HOSPITAL) {
      filters.requesterId = String(req.user.id);
      if (req.user.organizationId) {
        filters.requesterOrgId = String(req.user.organizationId);
      }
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

    if (!canAccessRequestRecord(req.user, request)) {
      return sendForbidden(res, 'You are not authorized to view this blood request');
    }

    return sendSuccess(res, 'Blood request details retrieved successfully', request);
  } catch (error) {
    next(error);
  }
};

const getBloodRequestDetails = async (req, res, next) => {
  try {
    const { id } = req.params;
    const details = await bloodRequestService.getBloodRequestDetails(id, req.user);
    return sendSuccess(res, 'Blood request coordination details retrieved successfully', details);
  } catch (error) {
    next(error);
  }
};

const respondToBloodRequest = async (req, res, next) => {
  try {
    const { id } = req.params;
    const result = await bloodRequestService.respondToBloodRequest(id, req.body, req.user);
    return sendSuccess(res, 'Blood request response recorded successfully', result);
  } catch (error) {
    next(error);
  }
};

const postBloodRequestMessage = async (req, res, next) => {
  try {
    const { id } = req.params;
    const result = await bloodRequestService.postBloodRequestMessage(id, req.body, req.user);
    return sendCreated(res, 'Coordination message sent successfully', result);
  } catch (error) {
    next(error);
  }
};

const confirmHospitalReceipt = async (req, res, next) => {
  try {
    const { id } = req.params;
    const result = await bloodRequestService.confirmHospitalReceipt(id, req.body || {}, req.user);
    return sendSuccess(res, 'Blood unit receipt confirmation recorded.', result);
  } catch (error) {
    next(error);
  }
};

const issueBloodRequest = async (req, res, next) => {
  try {
    const { id } = req.params;
    const result = await bloodRequestService.issueBloodRequest(id, req.body || {}, req.user);
    return sendSuccess(res, 'Blood units issuance recorded successfully.', result);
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
  getBloodRequestDetails,
  respondToBloodRequest,
  postBloodRequestMessage,
  confirmHospitalReceipt,
  issueBloodRequest,
  updateBloodRequest,
  deleteBloodRequest
};
