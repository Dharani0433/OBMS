const express = require('express');
const router = express.Router();
const bloodRequestController = require('../controllers/bloodRequestController');
const authMiddleware = require('../middleware/authMiddleware');
const {
  requireRole,
  requireVerifiedPrivilege,
  ROLES,
  PUBLIC_ROLES,
  BLOOD_BANK_OPERATORS
} = require('../middleware/roleMiddleware');
const validate = require('../middleware/validationMiddleware');
const {
  createBloodRequestValidator,
  updateBloodRequestValidator,
  respondBloodRequestValidator,
  postRequestMessageValidator,
  confirmReceiptValidator,
  issueBloodRequestValidator
} = require('../validators/bloodRequestValidator');

router.use(authMiddleware);

router.post(
  '/',
  requireRole([...PUBLIC_ROLES, ROLES.HOSPITAL, ...BLOOD_BANK_OPERATORS]),
  requireVerifiedPrivilege,
  createBloodRequestValidator,
  validate,
  bloodRequestController.createBloodRequest
);

router.get(
  '/',
  requireRole([...PUBLIC_ROLES, ROLES.HOSPITAL, ...BLOOD_BANK_OPERATORS]),
  bloodRequestController.getBloodRequests
);

router.get(
  '/:id/details',
  requireRole([...PUBLIC_ROLES, ROLES.HOSPITAL, ...BLOOD_BANK_OPERATORS]),
  bloodRequestController.getBloodRequestDetails
);

router.post(
  '/:id/respond',
  requireRole([...BLOOD_BANK_OPERATORS]),
  requireVerifiedPrivilege,
  respondBloodRequestValidator,
  validate,
  bloodRequestController.respondToBloodRequest
);

router.post(
  '/:id/messages',
  requireRole([...PUBLIC_ROLES, ROLES.HOSPITAL, ...BLOOD_BANK_OPERATORS]),
  requireVerifiedPrivilege,
  postRequestMessageValidator,
  validate,
  bloodRequestController.postBloodRequestMessage
);

router.post(
  '/:id/confirm-receipt',
  requireRole([...PUBLIC_ROLES, ROLES.HOSPITAL, ROLES.ADMIN]),
  requireVerifiedPrivilege,
  confirmReceiptValidator,
  validate,
  bloodRequestController.confirmHospitalReceipt
);

router.post(
  '/:id/issue',
  requireRole([...BLOOD_BANK_OPERATORS]),
  requireVerifiedPrivilege,
  issueBloodRequestValidator,
  validate,
  bloodRequestController.issueBloodRequest
);

router.get(
  '/:id',
  requireRole([...PUBLIC_ROLES, ROLES.HOSPITAL, ...BLOOD_BANK_OPERATORS]),
  bloodRequestController.getBloodRequestById
);

router.put(
  '/:id',
  requireRole([...PUBLIC_ROLES, ROLES.HOSPITAL, ...BLOOD_BANK_OPERATORS]),
  requireVerifiedPrivilege,
  updateBloodRequestValidator,
  validate,
  bloodRequestController.updateBloodRequest
);

router.delete(
  '/:id',
  requireRole([...PUBLIC_ROLES, ROLES.HOSPITAL, ROLES.ADMIN]),
  requireVerifiedPrivilege,
  bloodRequestController.deleteBloodRequest
);

module.exports = router;
