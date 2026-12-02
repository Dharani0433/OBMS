const express = require('express');
const router = express.Router();
const donorController = require('../controllers/donorController');
const authMiddleware = require('../middleware/authMiddleware');
const {
  requireRole,
  requireVerifiedPrivilege,
  ROLES,
  BLOOD_BANK_OPERATORS
} = require('../middleware/roleMiddleware');
const validate = require('../middleware/validationMiddleware');
const { updateDonorProfileValidator } = require('../validators/donorValidator');

router.use(authMiddleware);

router.get(
  '/profile',
  requireRole([ROLES.DONOR, ...BLOOD_BANK_OPERATORS]),
  donorController.getDonorProfile
);

router.put(
  '/profile',
  requireRole([ROLES.DONOR, ...BLOOD_BANK_OPERATORS]),
  requireVerifiedPrivilege,
  updateDonorProfileValidator,
  validate,
  donorController.updateDonorProfile
);

router.get(
  '/donations',
  requireRole([ROLES.DONOR, ...BLOOD_BANK_OPERATORS]),
  donorController.getDonorDonations
);

router.get(
  '/eligibility',
  requireRole([ROLES.DONOR, ...BLOOD_BANK_OPERATORS]),
  donorController.getDonorEligibility
);

module.exports = router;
