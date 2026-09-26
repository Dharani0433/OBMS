const express = require('express');
const router = express.Router();
const bloodRequestController = require('../controllers/bloodRequestController');
const authMiddleware = require('../middleware/authMiddleware');
const requireRole = require('../middleware/roleMiddleware');
const validate = require('../middleware/validationMiddleware');
const { createBloodRequestValidator, updateBloodRequestValidator } = require('../validators/bloodRequestValidator');

// All blood request routes require authentication
router.use(authMiddleware);

router.post(
  '/',
  requireRole(['RECIPIENT', 'ADMIN', 'STAFF', 'HOSPITAL', 'BLOOD_BANK']),
  createBloodRequestValidator,
  validate,
  bloodRequestController.createBloodRequest
);

router.get('/', bloodRequestController.getBloodRequests);
router.get('/:id', bloodRequestController.getBloodRequestById);

router.put(
  '/:id',
  requireRole(['ADMIN', 'STAFF', 'BLOOD_BANK', 'HOSPITAL', 'RECIPIENT']),
  updateBloodRequestValidator,
  validate,
  bloodRequestController.updateBloodRequest
);

router.delete('/:id', bloodRequestController.deleteBloodRequest);

module.exports = router;
