const express = require('express');
const { body } = require('express-validator');
const router = express.Router();
const recipientController = require('../controllers/recipientController');
const authMiddleware = require('../middleware/authMiddleware');
const { requireRole, ROLES, PUBLIC_ROLES, BLOOD_BANK_OPERATORS } = require('../middleware/roleMiddleware');
const validate = require('../middleware/validationMiddleware');

const updateRecipientValidator = [
  body('name')
    .optional()
    .trim()
    .isLength({ min: 2, max: 100 })
    .withMessage('Name must be between 2 and 100 characters'),
  body('phone')
    .optional()
    .trim()
    .matches(/^[0-9+\-\s()]{7,20}$/)
    .withMessage('Please provide a valid phone number'),
  body('gender')
    .optional({ checkFalsy: true })
    .toUpperCase()
    .isIn(['MALE', 'FEMALE', 'OTHER'])
    .withMessage('Gender must be MALE, FEMALE, or OTHER'),
  body('dateOfBirth')
    .optional({ checkFalsy: true })
    .isISO8601()
    .withMessage('dateOfBirth must be a valid ISO date')
];

router.use(authMiddleware);

router.get(
  '/profile',
  requireRole([...PUBLIC_ROLES, ROLES.HOSPITAL, ROLES.ADMIN]),
  recipientController.getRecipientProfile
);

router.put(
  '/profile',
  requireRole([...PUBLIC_ROLES, ROLES.HOSPITAL, ROLES.ADMIN]),
  updateRecipientValidator,
  validate,
  recipientController.updateRecipientProfile
);

router.get(
  '/requests',
  requireRole([...PUBLIC_ROLES, ROLES.HOSPITAL, ...BLOOD_BANK_OPERATORS]),
  recipientController.getRecipientRequests
);

module.exports = router;
