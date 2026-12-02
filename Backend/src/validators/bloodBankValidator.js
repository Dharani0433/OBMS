const { body, param } = require('express-validator');

const createBloodBankValidator = [
  body('name')
    .trim()
    .notEmpty()
    .withMessage('Blood bank name is required')
    .isLength({ min: 2, max: 200 })
    .withMessage('Name must be between 2 and 200 characters'),

  body('city')
    .custom((val, { req }) => {
      const c = val || (req.body.address && req.body.address.city);
      if (!c || !String(c).trim()) {
        throw new Error('City is required');
      }
      return true;
    }),

  body('contactNumber')
    .custom((val, { req }) => {
      const contact = val || req.body.phone;
      if (!contact || !String(contact).trim()) {
        throw new Error('Contact number/phone is required');
      }
      return true;
    }),

  body('email')
    .optional({ checkFalsy: true })
    .trim()
    .isEmail()
    .withMessage('Invalid email format')
    .normalizeEmail(),

  body('operatingStatus')
    .optional({ checkFalsy: true })
    .toUpperCase()
    .isIn(['OPEN', 'CLOSED'])
    .withMessage('operatingStatus must be OPEN or CLOSED')
];

const updateBloodBankValidator = [
  param('id').trim().notEmpty().withMessage('Blood bank ID is required'),

  body('name')
    .optional()
    .trim()
    .isLength({ min: 2, max: 200 })
    .withMessage('Name must be between 2 and 200 characters'),

  body('email')
    .optional({ checkFalsy: true })
    .trim()
    .isEmail()
    .withMessage('Invalid email format')
    .normalizeEmail(),

  body('operatingStatus')
    .optional({ checkFalsy: true })
    .toUpperCase()
    .isIn(['OPEN', 'CLOSED'])
    .withMessage('operatingStatus must be OPEN or CLOSED'),

  body('isVerified')
    .optional()
    .isBoolean()
    .withMessage('isVerified must be a boolean'),

  body('isActive')
    .optional()
    .isBoolean()
    .withMessage('isActive must be a boolean')
];

module.exports = {
  createBloodBankValidator,
  updateBloodBankValidator
};
