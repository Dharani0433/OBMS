const { body } = require('express-validator');
const { ALL_ROLES, PUBLIC_REGISTER_ROLES } = require('../middleware/roleMiddleware');

const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const VALID_ROLES = ALL_ROLES;
const VALID_REGISTRATION_INTENTS = [
  'INDIVIDUAL',
  'HOSPITAL_REPRESENTATIVE',
  'BLOOD_BANK_REPRESENTATIVE'
];
const INSTITUTIONAL_INTENTS = [
  'HOSPITAL_REPRESENTATIVE',
  'BLOOD_BANK_REPRESENTATIVE'
];

const sharedRoleSpecificRegistrationChecks = [
  body('registrationIntent')
    .optional({ checkFalsy: true })
    .trim()
    .toUpperCase()
    .isIn(VALID_REGISTRATION_INTENTS)
    .withMessage(`registrationIntent must be one of: ${VALID_REGISTRATION_INTENTS.join(', ')}`),

  body('designation')
    .optional({ checkFalsy: true })
    .trim()
    .isLength({ min: 2, max: 120 })
    .withMessage('Designation must be between 2 and 120 characters'),

  body('blood_group')
    .optional({ checkFalsy: true })
    .custom((val, { req }) => {
      const intent = String(req.body.registrationIntent || 'INDIVIDUAL').trim().toUpperCase();
      const bg = (val || req.body.bloodGroup || '').trim().toUpperCase();
      if (bg && INSTITUTIONAL_INTENTS.includes(intent)) {
        throw new Error('Personal blood group must not be collected for institutional registration');
      }
      if (bg && !BLOOD_GROUPS.includes(bg)) {
        throw new Error(`Blood group must be one of: ${BLOOD_GROUPS.join(', ')}`);
      }
      return true;
    }),

  body('bloodGroup')
    .optional({ checkFalsy: true })
    .custom((val, { req }) => {
      const intent = String(req.body.registrationIntent || 'INDIVIDUAL').trim().toUpperCase();
      const bg = String(val || '').trim().toUpperCase();
      if (bg && INSTITUTIONAL_INTENTS.includes(intent)) {
        throw new Error('Personal blood group must not be collected for institutional registration');
      }
      if (bg && !BLOOD_GROUPS.includes(bg)) {
        throw new Error(`Blood group must be one of: ${BLOOD_GROUPS.join(', ')}`);
      }
      return true;
    }),

  body('dateOfBirth')
    .optional({ checkFalsy: true })
    .custom((val, { req }) => {
      const intent = String(req.body.registrationIntent || 'INDIVIDUAL').trim().toUpperCase();
      if (val && INSTITUTIONAL_INTENTS.includes(intent)) {
        throw new Error('Personal date of birth must not be collected for institutional registration');
      }
      return true;
    })
    .isISO8601()
    .withMessage('Date of birth must be a valid ISO date (YYYY-MM-DD)'),

  body('gender')
    .optional({ checkFalsy: true })
    .custom((val, { req }) => {
      const intent = String(req.body.registrationIntent || 'INDIVIDUAL').trim().toUpperCase();
      if (val && INSTITUTIONAL_INTENTS.includes(intent)) {
        throw new Error('Personal gender must not be collected for institutional registration');
      }
      return true;
    })
    .toUpperCase()
    .isIn(['MALE', 'FEMALE', 'OTHER'])
    .withMessage('Gender must be MALE, FEMALE, or OTHER'),

  body().custom((_, { req }) => {
    const intent = String(req.body.registrationIntent || 'INDIVIDUAL').trim().toUpperCase();
    if (INSTITUTIONAL_INTENTS.includes(intent)) {
      const desig = String(req.body.designation || '').trim();
      if (desig.length < 2) {
        throw new Error('Representative designation / title is required for hospital or blood bank registration');
      }
    }
    return true;
  })
];

const registerValidator = [
  body('name')
    .custom((val, { req }) => {
      const name = val || req.body.fullName;
      if (!name || String(name).trim().length < 2) {
        throw new Error('Full name is required (at least 2 characters)');
      }
      if (String(name).trim().length > 100) {
        throw new Error('Name must be between 2 and 100 characters');
      }
      return true;
    }),

  body('email')
    .trim()
    .notEmpty()
    .withMessage('Email address is required')
    .isEmail()
    .withMessage('Please provide a valid email address')
    .normalizeEmail(),

  body('phone')
    .trim()
    .notEmpty()
    .withMessage('Phone number is required')
    .matches(/^[0-9+\-\s()]{7,20}$/)
    .withMessage('Please provide a valid phone number'),

  body('password')
    .notEmpty()
    .withMessage('Password is required')
    .isLength({ min: 6 })
    .withMessage('Password must be at least 6 characters long'),

  body('role')
    .optional()
    .toUpperCase()
    .isIn(VALID_ROLES)
    .withMessage(`Role must be one of: ${VALID_ROLES.join(', ')}`),

  ...sharedRoleSpecificRegistrationChecks
];

const firebaseSyncValidator = [
  ...sharedRoleSpecificRegistrationChecks
];

const loginValidator = [
  body('email')
    .trim()
    .notEmpty()
    .withMessage('Email is required')
    .isEmail()
    .withMessage('Please provide a valid email address')
    .normalizeEmail(),

  body('password')
    .notEmpty()
    .withMessage('Password is required')
];

const forgotPasswordValidator = [
  body('email')
    .trim()
    .notEmpty()
    .withMessage('Email address is required')
    .isEmail()
    .withMessage('Please provide a valid email address')
    .normalizeEmail()
];

const verifyEmailOtpValidator = [
  body('code')
    .trim()
    .notEmpty()
    .withMessage('Verification code is required')
    .matches(/^\d{6}$/)
    .withMessage('Verification code must be a 6-digit number')
];

module.exports = {
  BLOOD_GROUPS,
  VALID_ROLES,
  PUBLIC_REGISTER_ROLES,
  VALID_REGISTRATION_INTENTS,
  INSTITUTIONAL_INTENTS,
  registerValidator,
  firebaseSyncValidator,
  loginValidator,
  forgotPasswordValidator,
  verifyEmailOtpValidator
};
