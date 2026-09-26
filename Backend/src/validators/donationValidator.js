const { body, param } = require('express-validator');
const { BLOOD_GROUPS } = require('./authValidator');

const COMPONENTS = ['WHOLE_BLOOD', 'RBC', 'PLASMA', 'PLATELETS'];
const DONATION_STATUSES = ['SCHEDULED', 'COMPLETED', 'CANCELLED'];

const createDonationValidator = [
  body('blood_bank_id')
    .custom((val, { req }) => {
      const bank = val || req.body.bloodBankId || req.body.bloodBank;
      if (!bank) {
        throw new Error('Blood bank ID is required');
      }
      return true;
    }),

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

  body('units')
    .custom((val, { req }) => {
      const raw = val !== undefined ? val : req.body.quantity;
      if (raw === undefined || raw === null || raw === '') {
        throw new Error('Units count is required');
      }
      const num = Number(raw);
      if (isNaN(num) || num <= 0 || !Number.isInteger(num)) {
        throw new Error('Units must be a positive integer greater than 0');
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
    .optional(),

  body('notes')
    .optional()
    .trim()
    .isLength({ max: 500 })
    .withMessage('Notes cannot exceed 500 characters')
];

const updateDonationValidator = [
  param('id')
    .notEmpty()
    .withMessage('Donation ID is required'),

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
