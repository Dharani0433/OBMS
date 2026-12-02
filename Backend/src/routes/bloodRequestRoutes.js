const express = require('express');
const router = express.Router();
const bloodRequestController = require('../controllers/bloodRequestController');
const authMiddleware = require('../middleware/authMiddleware');
const {
  requireRole,
  requireVerifiedPrivilege,
  ROLES,
  BLOOD_BANK_OPERATORS
} = require('../middleware/roleMiddleware');
const validate = require('../middleware/validationMiddleware');
const {
  createBloodRequestValidator,
  updateBloodRequestValidator
} = require('../validators/bloodRequestValidator');

router.use(authMiddleware);

router.post(
  '/',
  requireRole([ROLES.RECIPIENT, ROLES.HOSPITAL, ...BLOOD_BANK_OPERATORS]),
  requireVerifiedPrivilege,
  createBloodRequestValidator,
  validate,
  bloodRequestController.createBloodRequest
);

router.get(
  '/',
  requireRole([ROLES.RECIPIENT, ROLES.HOSPITAL, ...BLOOD_BANK_OPERATORS]),
  bloodRequestController.getBloodRequests
);

router.get(
  '/:id',
  requireRole([ROLES.RECIPIENT, ROLES.HOSPITAL, ...BLOOD_BANK_OPERATORS]),
  bloodRequestController.getBloodRequestById
);

router.put(
  '/:id',
  requireRole([ROLES.RECIPIENT, ROLES.HOSPITAL, ...BLOOD_BANK_OPERATORS]),
  requireVerifiedPrivilege,
  updateBloodRequestValidator,
  validate,
  bloodRequestController.updateBloodRequest
);

router.delete(
  '/:id',
  requireRole([ROLES.RECIPIENT, ROLES.HOSPITAL, ROLES.ADMIN]),
  requireVerifiedPrivilege,
  bloodRequestController.deleteBloodRequest
);

module.exports = router;
