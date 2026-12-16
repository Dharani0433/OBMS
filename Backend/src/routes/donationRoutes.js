const express = require('express');
const router = express.Router();
const donationController = require('../controllers/donationController');
const authMiddleware = require('../middleware/authMiddleware');
const {
  requireRole,
  requireVerifiedPrivilege,
  PUBLIC_ROLES,
  BLOOD_BANK_OPERATORS
} = require('../middleware/roleMiddleware');
const validate = require('../middleware/validationMiddleware');
const { createDonationValidator, updateDonationValidator } = require('../validators/donationValidator');

router.use(authMiddleware);

router.post(
  '/',
  requireRole([...PUBLIC_ROLES, ...BLOOD_BANK_OPERATORS]),
  requireVerifiedPrivilege,
  createDonationValidator,
  validate,
  donationController.createDonation
);

router.get(
  '/',
  requireRole([...PUBLIC_ROLES, ...BLOOD_BANK_OPERATORS]),
  donationController.getDonations
);

router.get(
  '/:id',
  requireRole([...PUBLIC_ROLES, ...BLOOD_BANK_OPERATORS]),
  donationController.getDonationById
);

router.post(
  '/:id/acknowledge',
  requireRole([...PUBLIC_ROLES, ...BLOOD_BANK_OPERATORS]),
  donationController.acknowledgeDonation
);

router.put(
  '/:id',
  requireRole(BLOOD_BANK_OPERATORS),
  requireVerifiedPrivilege,
  updateDonationValidator,
  validate,
  donationController.updateDonation
);

module.exports = router;
