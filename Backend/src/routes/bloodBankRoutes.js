const express = require('express');
const router = express.Router();
const bloodBankController = require('../controllers/bloodBankController');
const authMiddleware = require('../middleware/authMiddleware');
const requireRole = require('../middleware/roleMiddleware');

// Public listing and detail
router.get('/', bloodBankController.getAllBloodBanks);
router.get('/:id', bloodBankController.getBloodBankById);

// Protected management routes
router.post(
  '/',
  authMiddleware,
  requireRole(['ADMIN', 'STAFF', 'BLOOD_BANK']),
  bloodBankController.createBloodBank
);

router.put(
  '/:id',
  authMiddleware,
  requireRole(['ADMIN', 'STAFF', 'BLOOD_BANK']),
  bloodBankController.updateBloodBank
);

module.exports = router;
