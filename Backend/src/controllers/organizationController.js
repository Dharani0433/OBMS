const organizationService = require('../services/organizationService');
const { sendSuccess, sendCreated } = require('../utils/response');

const applyForOrganization = async (req, res, next) => {
  try {
    const org = await organizationService.applyForOrganization(req.body, req.user);
    return sendCreated(
      res,
      'Organization onboarding application submitted and pending administrator verification.',
      org
    );
  } catch (err) {
    next(err);
  }
};

const resubmitOrganization = async (req, res, next) => {
  try {
    const org = await organizationService.resubmitOrganization(req.params.id, req.body, req.user);
    return sendSuccess(res, 'Organization application resubmitted for verification.', org);
  } catch (err) {
    next(err);
  }
};

const getMyOrganizations = async (req, res, next) => {
  try {
    const orgs = await organizationService.getMyOrganizations(req.user);
    return sendSuccess(res, 'Organization records retrieved.', orgs);
  } catch (err) {
    next(err);
  }
};

const listOrganizations = async (req, res, next) => {
  try {
    const orgs = await organizationService.listOrganizations(req.query, req.user);
    return sendSuccess(res, 'Organizations retrieved successfully.', orgs);
  } catch (err) {
    next(err);
  }
};

const getOrganizationById = async (req, res, next) => {
  try {
    const org = await organizationService.getOrganizationById(req.params.id, req.user);
    return sendSuccess(res, 'Organization details retrieved.', org);
  } catch (err) {
    next(err);
  }
};

const reviewOrganization = async (req, res, next) => {
  try {
    const org = await organizationService.reviewOrganizationApplication(req.params.id, req.body, req.user);
    return sendSuccess(res, 'Organization review decision applied.', org);
  } catch (err) {
    next(err);
  }
};

const updateOrganizationProfile = async (req, res, next) => {
  try {
    const org = await organizationService.updateOrganizationProfile(req.params.id, req.body, req.user);
    return sendSuccess(res, 'Organization profile updated.', org);
  } catch (err) {
    next(err);
  }
};

const listMembers = async (req, res, next) => {
  try {
    const members = await organizationService.listOrganizationMembers(req.params.id, req.user);
    return sendSuccess(res, 'Organization members retrieved.', members);
  } catch (err) {
    next(err);
  }
};

const createInvitation = async (req, res, next) => {
  try {
    const invite = await organizationService.createOrganizationInvitation(req.params.id, req.body, req.user);
    return sendCreated(res, 'Staff invitation generated.', invite);
  } catch (err) {
    next(err);
  }
};

const listInvitations = async (req, res, next) => {
  try {
    const invites = await organizationService.listOrganizationInvitations(req.params.id, req.user);
    return sendSuccess(res, 'Organization invitations retrieved.', invites);
  } catch (err) {
    next(err);
  }
};

const getMyInvitations = async (req, res, next) => {
  try {
    const invites = await organizationService.getMyInvitations(req.user);
    return sendSuccess(res, 'Pending invitations retrieved.', invites);
  } catch (err) {
    next(err);
  }
};

const revokeInvitation = async (req, res, next) => {
  try {
    const invite = await organizationService.revokeOrganizationInvitation(
      req.params.id,
      req.params.inviteId,
      req.user
    );
    return sendSuccess(res, 'Invitation revoked.', invite);
  } catch (err) {
    next(err);
  }
};

const acceptInvitation = async (req, res, next) => {
  try {
    const result = await organizationService.acceptOrganizationInvitation(req.body, req.user);
    return sendSuccess(res, 'Staff invitation accepted successfully.', result);
  } catch (err) {
    next(err);
  }
};

const revokeMember = async (req, res, next) => {
  try {
    const result = await organizationService.revokeOrganizationMember(
      req.params.id,
      req.params.memberId,
      req.user
    );
    return sendSuccess(res, 'Organization member access revoked.', result);
  } catch (err) {
    next(err);
  }
};

const declineInvitation = async (req, res, next) => {
  try {
    const result = await organizationService.declineOrganizationInvitation(req.params.inviteId, req.user);
    return sendSuccess(res, 'Staff invitation declined.', result);
  } catch (err) {
    next(err);
  }
};

const resendInvitation = async (req, res, next) => {
  try {
    const result = await organizationService.resendOrganizationInvitation(
      req.params.id,
      req.params.inviteId,
      req.user
    );
    return sendSuccess(res, 'Staff invitation reissued.', result);
  } catch (err) {
    next(err);
  }
};

const switchActiveOrganization = async (req, res, next) => {
  try {
    const result = await organizationService.switchActiveOrganization(req.body.organizationId, req.user);
    return sendSuccess(res, 'Active organization context switched successfully.', result);
  } catch (err) {
    next(err);
  }
};

const getOrganizationReports = async (req, res, next) => {
  try {
    const report = await organizationService.getOrganizationReports(req.params.id, req.query, req.user);
    return sendSuccess(res, 'Organization operational report generated.', report);
  } catch (err) {
    next(err);
  }
};

const getOrganizationAuditLogs = async (req, res, next) => {
  try {
    const logs = await organizationService.getOrganizationAuditLogs(req.params.id, req.query, req.user);
    return sendSuccess(res, 'Organization audit logs retrieved.', logs);
  } catch (err) {
    next(err);
  }
};

module.exports = {
  applyForOrganization,
  resubmitOrganization,
  getMyOrganizations,
  listOrganizations,
  getOrganizationById,
  reviewOrganization,
  updateOrganizationProfile,
  listMembers,
  createInvitation,
  listInvitations,
  getMyInvitations,
  revokeInvitation,
  declineInvitation,
  resendInvitation,
  acceptInvitation,
  switchActiveOrganization,
  getOrganizationReports,
  getOrganizationAuditLogs,
  revokeMember
};
