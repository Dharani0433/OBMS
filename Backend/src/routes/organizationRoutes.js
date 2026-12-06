const express = require('express');
const router = express.Router();
const organizationController = require('../controllers/organizationController');
const authMiddleware = require('../middleware/authMiddleware');
const { requireRole, requireVerifiedPrivilege, ROLES } = require('../middleware/roleMiddleware');
const validate = require('../middleware/validationMiddleware');
const {
  applyOrganizationValidator,
  reviewOrganizationValidator,
  updateOrganizationProfileValidator,
  createInvitationValidator,
  acceptInvitationValidator
} = require('../validators/organizationValidator');

router.use(authMiddleware);

router.post('/apply', applyOrganizationValidator, validate, organizationController.applyForOrganization);
router.get('/my', organizationController.getMyOrganizations);
router.get('/invitations/my', organizationController.getMyInvitations);
router.post('/invitations/accept', acceptInvitationValidator, validate, organizationController.acceptInvitation);

router.get('/', organizationController.listOrganizations);
router.get('/:id', organizationController.getOrganizationById);
router.put('/:id/resubmit', organizationController.resubmitOrganization);
router.put('/:id/review', requireRole(ROLES.ADMIN), reviewOrganizationValidator, validate, organizationController.reviewOrganization);
router.put('/:id/profile', requireVerifiedPrivilege, updateOrganizationProfileValidator, validate, organizationController.updateOrganizationProfile);

router.get('/:id/members', requireVerifiedPrivilege, organizationController.listMembers);
router.delete('/:id/members/:memberId', requireVerifiedPrivilege, organizationController.revokeMember);
router.get('/:id/invitations', requireVerifiedPrivilege, organizationController.listInvitations);
router.post('/:id/invitations', requireVerifiedPrivilege, createInvitationValidator, validate, organizationController.createInvitation);
router.delete('/:id/invitations/:inviteId', requireVerifiedPrivilege, organizationController.revokeInvitation);

module.exports = router;
