const { body } = require('express-validator');
const { BLOOD_GROUPS } = require('./authValidator');

const updateDonorProfileValidator = [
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

  body('blood_group')
    .optional({ checkFalsy: true })
    .toUpperCase()
    .isIn(BLOOD_GROUPS)
    .withMessage(`Blood group must be one of: ${BLOOD_GROUPS.join(', ')}`),

  body('bloodGroup')
    .optional({ checkFalsy: true })
    .toUpperCase()
    .isIn(BLOOD_GROUPS)
    .withMessage(`Blood group must be one of: ${BLOOD_GROUPS.join(', ')}`),

  body('weightKg')
    .optional({ nullable: true })
    .isFloat({ min: 30, max: 300 })
    .withMessage('weightKg must be between 30 and 300'),

  body('gender')
    .optional({ checkFalsy: true })
    .toUpperCase()
    .isIn(['MALE', 'FEMALE', 'OTHER'])
    .withMessage('Gender must be MALE, FEMALE, or OTHER'),

  body('date_of_birth')
    .optional({ checkFalsy: true })
    .isISO8601()
    .withMessage('Date of birth must be a valid date (YYYY-MM-DD)'),

  body('dateOfBirth')
    .optional({ checkFalsy: true })
    .isISO8601()
    .withMessage('dateOfBirth must be a valid date (YYYY-MM-DD)'),

  body('address')
    .optional()
    .custom((val) => {
      if (typeof val === 'string' && val.trim().length > 255) {
        throw new Error('Address cannot exceed 255 characters');
      }
      return true;
    }),

  body('city')
    .optional()
    .trim()
    .isLength({ max: 100 })
    .withMessage('City cannot exceed 100 characters'),

  body('state')
    .optional()
    .trim()
    .isLength({ max: 100 })
    .withMessage('State cannot exceed 100 characters'),

  body('pincode')
    .optional()
    .trim()
    .matches(/^[0-9A-Za-z\s-]{4,10}$/)
    .withMessage('Pincode must be valid'),

  body('preferredBloodBankId')
    .optional({ nullable: true })
    .trim()
    .isLength({ max: 128 })
    .withMessage('preferredBloodBankId is invalid'),

  body('medicalNotes')
    .optional()
    .trim()
    .isLength({ max: 500 })
    .withMessage('medicalNotes cannot exceed 500 characters')
];

module.exports = {
  updateDonorProfileValidator
};
