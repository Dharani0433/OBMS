const { body, param } = require('express-validator');
const { BLOOD_GROUPS } = require('./authValidator');
const { COMPONENTS } = require('./donationValidator');

const URGENCIES = ['NORMAL', 'URGENT', 'EMERGENCY'];
const REQUEST_STATUSES = ['PENDING', 'APPROVED', 'FULFILLED', 'REJECTED', 'CANCELLED'];

const createBloodRequestValidator = [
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

  body('units_required')
    .notEmpty()
    .withMessage('Units required is required')
    .isInt({ min: 1 })
    .withMessage('Units required must be an integer greater than 0'),

  body('hospital')
    .trim()
    .notEmpty()
    .withMessage('Hospital name is required')
    .isLength({ max: 150 })
    .withMessage('Hospital name cannot exceed 150 characters'),

  body('location')
    .optional()
    .trim()
    .isLength({ max: 150 })
    .withMessage('Location cannot exceed 150 characters'),

  body('required_date')
    .notEmpty()
    .withMessage('Required date is required')
    .isISO8601()
    .withMessage('Required date must be a valid date format (YYYY-MM-DD)'),

  body('urgency')
    .optional()
    .toUpperCase()
    .isIn(URGENCIES)
    .withMessage(`Urgency must be one of: ${URGENCIES.join(', ')}`),

  body('notes')
    .optional()
    .trim()
    .isLength({ max: 500 })
    .withMessage('Notes cannot exceed 500 characters')
];

const updateBloodRequestValidator = [
  param('id')
    .isInt({ min: 1 })
    .withMessage('Request ID must be a valid positive integer'),

  body('status')
    .optional()
    .toUpperCase()
    .isIn(REQUEST_STATUSES)
    .withMessage(`Status must be one of: ${REQUEST_STATUSES.join(', ')}`),

  body('units_required')
    .optional()
    .isInt({ min: 1 })
    .withMessage('Units required must be greater than 0'),

  body('urgency')
    .optional()
    .toUpperCase()
    .isIn(URGENCIES)
    .withMessage(`Urgency must be one of: ${URGENCIES.join(', ')}`),

  body('notes')
    .optional()
    .trim()
    .isLength({ max: 500 })
    .withMessage('Notes cannot exceed 500 characters')
];

module.exports = {
  URGENCIES,
  REQUEST_STATUSES,
  createBloodRequestValidator,
  updateBloodRequestValidator
};
