const { body, param } = require('express-validator');
const { BLOOD_GROUPS } = require('./authValidator');

const COMPONENTS = ['WHOLE_BLOOD', 'RBC', 'PLASMA', 'PLATELETS'];
const DONATION_STATUSES = ['SCHEDULED', 'COMPLETED', 'CANCELLED'];

const createDonationValidator = [
  body('blood_bank_id')
    .notEmpty()
    .withMessage('Blood bank ID is required')
    .isInt({ min: 1 })
    .withMessage('Blood bank ID must be a positive integer'),

  body('blood_group')
    .notEmpty()
    .withMessage('Blood group is required')
    .toUpperCase()
    .isIn(BLOOD_GROUPS)
    .withMessage(`Blood group must be one of: ${BLOOD_GROUPS.join(', ')}`),

  body('component')
    .optional()
    .toUpperCase()
    .isIn(COMPONENTS)
    .withMessage(`Component must be one of: ${COMPONENTS.join(', ')}`),

  body('units')
    .notEmpty()
    .withMessage('Units count is required')
    .isInt({ min: 1 })
    .withMessage('Units must be a positive integer greater than 0'),

  body('donation_date')
    .notEmpty()
    .withMessage('Donation date is required')
    .isISO8601()
    .withMessage('Donation date must be a valid date format (YYYY-MM-DD)'),

  body('status')
    .optional()
    .toUpperCase()
    .isIn(DONATION_STATUSES)
    .withMessage(`Status must be one of: ${DONATION_STATUSES.join(', ')}`),

  body('notes')
    .optional()
    .trim()
    .isLength({ max: 500 })
    .withMessage('Notes cannot exceed 500 characters')
];

const updateDonationValidator = [
  param('id')
    .isInt({ min: 1 })
    .withMessage('Donation ID must be a valid positive integer'),

  body('status')
    .optional()
    .toUpperCase()
    .isIn(DONATION_STATUSES)
    .withMessage(`Status must be one of: ${DONATION_STATUSES.join(', ')}`),

  body('units')
    .optional()
    .isInt({ min: 1 })
    .withMessage('Units must be greater than 0'),

  body('notes')
    .optional()
    .trim()
    .isLength({ max: 500 })
    .withMessage('Notes cannot exceed 500 characters')
];

module.exports = {
  COMPONENTS,
  DONATION_STATUSES,
  createDonationValidator,
  updateDonationValidator
};
