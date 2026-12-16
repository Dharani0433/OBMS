const { body, param } = require('express-validator');

const applyOrganizationValidator = [
  body('name')
    .trim()
    .notEmpty()
    .withMessage('Organization name is required')
    .isLength({ min: 3, max: 200 })
    .withMessage('Organization name must be between 3 and 200 characters'),
  body('organizationType')
    .trim()
    .notEmpty()
    .toUpperCase()
    .isIn(['BLOOD_BANK', 'HOSPITAL'])
    .withMessage('organizationType must be BLOOD_BANK or HOSPITAL'),
  body('city').trim().notEmpty().withMessage('City is required').isLength({ max: 100 }),
  body('officialEmail').trim().notEmpty().isEmail().withMessage('Valid official email is required').normalizeEmail(),
  body('phone').trim().notEmpty().withMessage('Official phone number is required').isLength({ min: 7, max: 25 }),
  body('licenseNumber').trim().notEmpty().withMessage('License / registration number is required').isLength({ max: 120 }),
  body('operatingHours').trim().notEmpty().withMessage('Operating hours are required').isLength({ max: 160 }),
  body('authorizedContactName').optional().trim().isLength({ max: 120 }),
  body('authorizedContactEmail').optional({ checkFalsy: true }).trim().isEmail().normalizeEmail(),
  body('authorizedContactPhone').optional({ checkFalsy: true }).trim().isLength({ min: 7, max: 25 })
];

const reviewOrganizationValidator = [
  param('id').trim().notEmpty().withMessage('Organization ID is required'),
  body('decision')
    .trim()
    .notEmpty()
    .toUpperCase()
    .isIn(['VERIFY', 'REQUEST_CORRECTION', 'REJECT', 'SUSPEND', 'REACTIVATE'])
    .withMessage('Invalid review decision'),
  body('note').optional().trim().isLength({ max: 800 })
];

const updateOrganizationProfileValidator = [
  param('id').trim().notEmpty().withMessage('Organization ID is required'),
  body('city').optional().trim().isLength({ min: 2, max: 100 }),
  body('officialEmail').optional({ checkFalsy: true }).trim().isEmail().normalizeEmail(),
  body('phone').optional().trim().isLength({ min: 7, max: 25 }),
  body('operatingHours').optional().trim().isLength({ max: 160 })
];

const createInvitationValidator = [
  param('id').trim().notEmpty().withMessage('Organization ID is required'),
  body('email').trim().notEmpty().isEmail().withMessage('Valid invitee email is required').normalizeEmail(),
  body('role')
    .optional({ checkFalsy: true })
    .trim()
    .toUpperCase()
    .isIn(['STAFF', 'BLOOD_BANK', 'HOSPITAL'])
    .withMessage('Invited role must be STAFF, BLOOD_BANK, or HOSPITAL'),
  body('memberRole')
    .optional({ checkFalsy: true })
    .trim()
    .toUpperCase()
    .isIn(['ORG_MANAGER', 'HOSPITAL_STAFF', 'STAFF'])
    .withMessage('memberRole must be ORG_MANAGER, HOSPITAL_STAFF, or STAFF'),
  body('expiresInHours').optional().isInt({ min: 1, max: 336 })
];

const switchOrganizationValidator = [
  body('organizationId').trim().notEmpty().withMessage('organizationId is required')
];

const acceptInvitationValidator = [
  body().custom((_, { req }) => {
    if (!req.body.inviteId && !req.body.inviteCode) {
      throw new Error('Either inviteId or inviteCode is required');
    }
    return true;
  })
];

module.exports = {
  applyOrganizationValidator,
  reviewOrganizationValidator,
  updateOrganizationProfileValidator,
  createInvitationValidator,
  acceptInvitationValidator,
  switchOrganizationValidator
};
