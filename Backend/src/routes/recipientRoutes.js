const express = require('express');
const router = express.Router();
const recipientController = require('../controllers/recipientController');
const authMiddleware = require('../middleware/authMiddleware');
const requireRole = require('../middleware/roleMiddleware');

// All recipient routes require authentication
router.use(authMiddleware);

router.get(
  '/profile',
  requireRole(['RECIPIENT', 'ADMIN']),
  recipientController.getRecipientProfile
);

router.put(
  '/profile',
  requireRole(['RECIPIENT', 'ADMIN']),
  recipientController.updateRecipientProfile
);

router.get(
  '/requests',
  requireRole(['RECIPIENT', 'ADMIN', 'BLOOD_BANK', 'HOSPITAL']),
  recipientController.getRecipientRequests
);

module.exports = router;
