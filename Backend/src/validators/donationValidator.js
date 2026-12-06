const { body, param } = require('express-validator');
const { BLOOD_GROUPS } = require('./authValidator');

const COMPONENTS = ['WHOLE_BLOOD', 'RBC', 'PLASMA', 'PLATELETS'];
const DONATION_STATUSES = [
  'SCHEDULED',
  'COLLECTED',
  'PENDING_SCREENING',
  'COMPLETED',
  'DEFERRED',
  'CANCELLED'
];

const createDonationValidator = [
  body('blood_bank_id')
    .custom((val, { req }) => {
      const bank = val || req.body.bloodBankId || req.body.bloodBank;
      if (!bank || !String(bank).trim()) {
        throw new Error('Blood bank ID is required');
      }
      return true;
    }),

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

  body('units')
    .custom((val, { req }) => {
      const raw = val !== undefined ? val : req.body.quantity;
      if (raw === undefined || raw === null || raw === '') {
        throw new Error('Units count is required');
      }
      const num = Number(raw);
      if (isNaN(num) || num <= 0 || !Number.isInteger(num) || num > 5) {
        throw new Error('Units must be a positive integer between 1 and 5');
      }
      return true;
    }),

  body('donation_date')
    .custom((val, { req }) => {
      const raw = val || req.body.donationDate || req.body.date;
      if (!raw) {
        throw new Error('Donation date is required');
      }
      if (isNaN(Date.parse(raw))) {
        throw new Error('Donation date must be a valid date format (YYYY-MM-DD)');
      }
      return true;
    }),

  body('status')
    .optional({ checkFalsy: true })
    .custom((val, { req }) => {
      const st = String(val || req.body.donationStatus || '').toUpperCase();
      if (st && !DONATION_STATUSES.includes(st)) {
        throw new Error(`Status must be one of: ${DONATION_STATUSES.join(', ')}`);
      }
      return true;
    }),

  body('notes')
    .optional()
    .trim()
    .isLength({ max: 500 })
    .withMessage('Notes cannot exceed 500 characters')
];

const updateDonationValidator = [
  param('id')
    .trim()
    .notEmpty()
    .withMessage('Donation ID is required'),

  body('status')
    .optional({ checkFalsy: true })
    .toUpperCase()
    .isIn(DONATION_STATUSES)
    .withMessage(`Status must be one of: ${DONATION_STATUSES.join(', ')}`),

  body('donationStatus')
    .optional({ checkFalsy: true })
    .toUpperCase()
    .isIn(DONATION_STATUSES)
    .withMessage(`donationStatus must be one of: ${DONATION_STATUSES.join(', ')}`),

  body('units')
    .optional()
    .isInt({ min: 1, max: 5 })
    .withMessage('Units must be between 1 and 5'),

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
