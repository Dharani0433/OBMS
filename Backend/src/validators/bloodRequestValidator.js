const { body, param } = require('express-validator');
const { BLOOD_GROUPS } = require('./authValidator');

const URGENCIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL', 'NORMAL', 'URGENT', 'EMERGENCY'];
const REQUEST_STATUSES = ['PENDING', 'APPROVED', 'FULFILLED', 'REJECTED', 'CANCELLED'];

const createBloodRequestValidator = [
  body('blood_group')
    .custom((val, { req }) => {
      const bg = String(val || req.body.bloodGroup || '').trim().toUpperCase();
      if (!bg) {
        throw new Error('Blood group is required');
      }
      if (!BLOOD_GROUPS.includes(bg)) {
        throw new Error(`Blood group must be one of: ${BLOOD_GROUPS.join(', ')}`);
      }
      return true;
    }),

  body('component').optional(),

  body('units_required')
    .custom((val, { req }) => {
      const raw =
        val !== undefined
          ? val
          : req.body.units !== undefined
          ? req.body.units
          : req.body.requiredQuantity;
      if (raw === undefined || raw === null || raw === '') {
        throw new Error('Units required is required');
      }
      const num = Number(raw);
      if (isNaN(num) || num <= 0 || !Number.isInteger(num) || num > 50) {
        throw new Error('Units required must be an integer between 1 and 50');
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

  body('bloodBankId')
    .optional({ checkFalsy: true })
    .trim()
    .isLength({ max: 128 })
    .withMessage('bloodBankId is invalid'),

  body('required_date')
    .custom((val, { req }) => {
      const raw = val || req.body.requiredDate || req.body.date || req.body.requestedAt;
      if (!raw) {
        throw new Error('Required date is required');
      }
      if (isNaN(Date.parse(raw))) {
        throw new Error('Required date must be a valid date format (YYYY-MM-DD)');
      }
      return true;
    }),

  body('urgency')
    .optional({ checkFalsy: true })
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
    .trim()
    .notEmpty()
    .withMessage('Request ID is required'),

  body('status')
    .optional({ checkFalsy: true })
    .toUpperCase()
    .isIn(REQUEST_STATUSES)
    .withMessage(`Status must be one of: ${REQUEST_STATUSES.join(', ')}`),

  body('requestStatus')
    .optional({ checkFalsy: true })
    .toUpperCase()
    .isIn(REQUEST_STATUSES)
    .withMessage(`requestStatus must be one of: ${REQUEST_STATUSES.join(', ')}`),

  body('units_required')
    .optional()
    .isInt({ min: 1, max: 50 })
    .withMessage('Units required must be between 1 and 50'),

  body('requiredQuantity')
    .optional()
    .isInt({ min: 1, max: 50 })
    .withMessage('requiredQuantity must be between 1 and 50'),

  body('urgency')
    .optional({ checkFalsy: true })
    .toUpperCase()
    .isIn(URGENCIES)
    .withMessage(`Urgency must be one of: ${URGENCIES.join(', ')}`),

  body('notes')
    .optional()
    .trim()
    .isLength({ max: 500 })
    .withMessage('Notes cannot exceed 500 characters'),

  body('rejectionReason')
    .optional()
    .trim()
    .isLength({ max: 500 })
    .withMessage('Rejection reason cannot exceed 500 characters')
];

const respondBloodRequestValidator = [
  param('id').trim().notEmpty().withMessage('Request ID is required'),
  body('action')
    .trim()
    .notEmpty()
    .toUpperCase()
    .isIn(['ACKNOWLEDGE', 'WAITING_FOR_STOCK', 'REFER', 'READY_FOR_COLLECTION', 'REQUEST_INFO', 'NOTE'])
    .withMessage('action must be ACKNOWLEDGE, WAITING_FOR_STOCK, REFER, READY_FOR_COLLECTION, REQUEST_INFO, or NOTE'),
  body('message').optional().trim().isLength({ max: 1000 }),
  body('referToBankId').optional({ checkFalsy: true }).trim().isLength({ max: 128 }),
  body('assignedBankId').optional({ checkFalsy: true }).trim().isLength({ max: 128 })
];

const postRequestMessageValidator = [
  param('id').trim().notEmpty().withMessage('Request ID is required'),
  body('message')
    .trim()
    .notEmpty()
    .withMessage('Message body is required')
    .isLength({ max: 1000 })
    .withMessage('Message cannot exceed 1000 characters'),
  body('messageType').optional({ checkFalsy: true }).trim().toUpperCase().isLength({ max: 60 })
];

const confirmReceiptValidator = [
  param('id').trim().notEmpty().withMessage('Request ID is required'),
  body('note').optional({ checkFalsy: true }).trim().isLength({ max: 1000 }),
  body('receivedQuantity').optional({ nullable: true }).isInt({ min: 1, max: 100 }).withMessage('receivedQuantity must be a positive integer'),
  body('discrepancyNote').optional({ checkFalsy: true }).trim().isLength({ max: 1000 })
];

const issueBloodRequestValidator = [
  param('id').trim().notEmpty().withMessage('Request ID is required'),
  body('issuedTo').optional({ checkFalsy: true }).trim().isLength({ max: 200 }),
  body('crossMatchRef').optional({ checkFalsy: true }).trim().isLength({ max: 120 }),
  body('courierName').optional({ checkFalsy: true }).trim().isLength({ max: 120 }),
  body('notes').optional({ checkFalsy: true }).trim().isLength({ max: 1000 })
];

module.exports = {
  URGENCIES,
  REQUEST_STATUSES,
  createBloodRequestValidator,
  updateBloodRequestValidator,
  respondBloodRequestValidator,
  postRequestMessageValidator,
  confirmReceiptValidator,
  issueBloodRequestValidator
};
