const { body, param } = require('express-validator');
const { BLOOD_GROUPS } = require('./authValidator');

const VALID_INVENTORY_STATUSES = [
  'AVAILABLE',
  'QUARANTINE',
  'PENDING_SCREENING',
  'RESERVED',
  'USED',
  'EXPIRED',
  'DISCARDED'
];

const VALID_COMPONENT_INPUTS = [
  'WHOLE BLOOD',
  'WHOLE_BLOOD',
  'PLASMA',
  'FRESH FROZEN PLASMA',
  'FFP',
  'PLATELETS',
  'RED BLOOD CELLS',
  'PACKED RED CELLS',
  'PACKED RED BLOOD CELLS',
  'RBC',
  'PRBC'
];

const createInventoryValidator = [
  body('bloodGroup')
    .custom((val, { req }) => {
      const bg = String(val || req.body.blood_group || '').trim().toUpperCase();
      if (!bg) throw new Error('Blood group is required');
      if (!BLOOD_GROUPS.includes(bg)) {
        throw new Error(`Blood group must be one of: ${BLOOD_GROUPS.join(', ')}`);
      }
      return true;
    }),

  body('bloodBankId')
    .custom((val, { req }) => {
      const bankId = String(val || req.body.blood_bank_id || '').trim();
      if (!bankId) throw new Error('bloodBankId is required');
      return true;
    }),

  body('quantity')
    .custom((val, { req }) => {
      const raw = val !== undefined ? val : req.body.units_available;
      if (raw === undefined || raw === null || raw === '') {
        throw new Error('Quantity / units_available is required');
      }
      const num = Number(raw);
      if (!Number.isInteger(num) || num <= 0) {
        throw new Error('Inventory quantity must be a positive integer greater than 0');
      }
      return true;
    }),

  body('componentType')
    .optional({ checkFalsy: true })
    .custom((val, { req }) => {
      const comp = String(val || req.body.component || '').trim().toUpperCase().replace(/[_-]+/g, ' ');
      if (comp && !VALID_COMPONENT_INPUTS.includes(comp)) {
        throw new Error('Invalid blood component type');
      }
      return true;
    }),

  body('collectedDate')
    .optional({ checkFalsy: true })
    .isISO8601()
    .withMessage('collectedDate must be a valid ISO date'),

  body('collection_date')
    .optional({ checkFalsy: true })
    .isISO8601()
    .withMessage('collection_date must be a valid ISO date'),

  body('expiryDate')
    .optional({ checkFalsy: true })
    .isISO8601()
    .withMessage('expiryDate must be a valid ISO date'),

  body('expiry_date')
    .optional({ checkFalsy: true })
    .isISO8601()
    .withMessage('expiry_date must be a valid ISO date'),

  body('status')
    .optional({ checkFalsy: true })
    .toUpperCase()
    .isIn(VALID_INVENTORY_STATUSES)
    .withMessage(`Status must be one of: ${VALID_INVENTORY_STATUSES.join(', ')}`)
];

const updateInventoryValidator = [
  param('id').trim().notEmpty().withMessage('Inventory ID is required'),

  body('bloodGroup')
    .optional({ checkFalsy: true })
    .toUpperCase()
    .isIn(BLOOD_GROUPS)
    .withMessage(`Blood group must be one of: ${BLOOD_GROUPS.join(', ')}`),

  body('blood_group')
    .optional({ checkFalsy: true })
    .toUpperCase()
    .isIn(BLOOD_GROUPS)
    .withMessage(`Blood group must be one of: ${BLOOD_GROUPS.join(', ')}`),

  body('quantity')
    .optional()
    .isInt({ min: 0 })
    .withMessage('Quantity cannot be negative'),

  body('units_available')
    .optional()
    .isInt({ min: 0 })
    .withMessage('units_available cannot be negative'),

  body('expiryDate')
    .optional({ checkFalsy: true })
    .isISO8601()
    .withMessage('expiryDate must be a valid ISO date'),

  body('status')
    .optional({ checkFalsy: true })
    .toUpperCase()
    .isIn(VALID_INVENTORY_STATUSES)
    .withMessage(`Status must be one of: ${VALID_INVENTORY_STATUSES.join(', ')}`)
];

const releaseInventoryValidator = [
  param('id').trim().notEmpty().withMessage('Inventory ID is required'),
  body('screeningPassed')
    .isBoolean()
    .custom((val) => {
      if (val !== true) {
        throw new Error('screeningPassed must be true to release quarantined blood');
      }
      return true;
    }),
  body('ttiStatus')
    .trim()
    .toUpperCase()
    .equals('NEGATIVE')
    .withMessage('ttiStatus must be NEGATIVE to release inventory'),
  body('screeningNotes')
    .optional()
    .trim()
    .isLength({ max: 500 })
    .withMessage('screeningNotes cannot exceed 500 characters')
];

module.exports = {
  VALID_INVENTORY_STATUSES,
  createInventoryValidator,
  updateInventoryValidator,
  releaseInventoryValidator
};
