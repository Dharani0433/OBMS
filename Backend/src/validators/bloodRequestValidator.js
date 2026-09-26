const { body, param } = require('express-validator');
const { BLOOD_GROUPS } = require('./authValidator');
const { COMPONENTS } = require('./donationValidator');

const URGENCIES = ['NORMAL', 'URGENT', 'EMERGENCY'];
const REQUEST_STATUSES = ['PENDING', 'APPROVED', 'FULFILLED', 'REJECTED', 'CANCELLED'];

const createBloodRequestValidator = [
  body('blood_group')
    .custom((val, { req }) => {
      const bg = (val || req.body.bloodGroup || '').toUpperCase();
      if (!bg) {
        throw new Error('Blood group is required');
      }
      if (!BLOOD_GROUPS.includes(bg)) {
        throw new Error(`Blood group must be one of: ${BLOOD_GROUPS.join(', ')}`);
      }
      return true;
    }),

  body('component')
    .optional(),

  body('units_required')
    .custom((val, { req }) => {
      const raw = val !== undefined ? val : (req.body.units !== undefined ? req.body.units : req.body.requiredQuantity);
      if (raw === undefined || raw === null || raw === '') {
        throw new Error('Units required is required');
      }
      const num = Number(raw);
      if (isNaN(num) || num <= 0 || !Number.isInteger(num)) {
        throw new Error('Units required must be an integer greater than 0');
      }
      return true;
    }),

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
    .custom((val, { req }) => {
      const raw = val || req.body.date || req.body.requestedAt;
      if (!raw) {
        throw new Error('Required date is required');
      }
      if (isNaN(Date.parse(raw))) {
        throw new Error('Required date must be a valid date format (YYYY-MM-DD)');
      }
      return true;
    }),

  body('urgency')
    .optional(),

  body('notes')
    .optional()
    .trim()
    .isLength({ max: 500 })
    .withMessage('Notes cannot exceed 500 characters')
];

const updateBloodRequestValidator = [
  param('id')
    .notEmpty()
    .withMessage('Request ID is required'),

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
