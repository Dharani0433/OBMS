const express = require('express');
const router = express.Router();
const donorController = require('../controllers/donorController');
const authMiddleware = require('../middleware/authMiddleware');
const requireRole = require('../middleware/roleMiddleware');
const validate = require('../middleware/validationMiddleware');
const { updateDonorProfileValidator } = require('../validators/donorValidator');

// All donor routes require authentication
router.use(authMiddleware);

router.get(
  '/profile',
  requireRole(['DONOR', 'ADMIN']),
  donorController.getDonorProfile
);

router.put(
  '/profile',
  requireRole(['DONOR', 'ADMIN']),
  updateDonorProfileValidator,
  validate,
  donorController.updateDonorProfile
);

router.get(
  '/donations',
  requireRole(['DONOR', 'ADMIN', 'BLOOD_BANK']),
  donorController.getDonorDonations
);

router.get(
  '/eligibility',
  requireRole(['DONOR', 'ADMIN', 'BLOOD_BANK']),
  donorController.getDonorEligibility
);

module.exports = router;
