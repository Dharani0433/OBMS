const express = require('express');
const router = express.Router();
const donationController = require('../controllers/donationController');
const authMiddleware = require('../middleware/authMiddleware');
const requireRole = require('../middleware/roleMiddleware');
const validate = require('../middleware/validationMiddleware');
const { createDonationValidator, updateDonationValidator } = require('../validators/donationValidator');

// All donation routes require authentication
router.use(authMiddleware);

router.post(
  '/',
  requireRole(['DONOR', 'ADMIN', 'STAFF', 'BLOOD_BANK']),
  createDonationValidator,
  validate,
  donationController.createDonation
);

router.get('/', donationController.getDonations);
router.get('/:id', donationController.getDonationById);

router.put(
  '/:id',
  requireRole(['ADMIN', 'STAFF', 'BLOOD_BANK']),
  updateDonationValidator,
  validate,
  donationController.updateDonation
);

module.exports = router;
