const { body, param } = require('express-validator');

const APPOINTMENT_STATUSES = ['BOOKED', 'CONFIRMED', 'COMPLETED', 'CANCELLED', 'NO_SHOW'];

const createAppointmentValidator = [
  body('bloodBankId')
    .custom((val, { req }) => {
      const bankId = String(val || req.body.blood_bank_id || '').trim();
      if (!bankId) throw new Error('bloodBankId is required');
      return true;
    }),

  body('appointmentDate')
    .notEmpty()
    .withMessage('appointmentDate is required')
    .isISO8601()
    .withMessage('appointmentDate must be a valid ISO date (YYYY-MM-DD)')
    .custom((val) => {
      const d = new Date(val);
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      if (d < today) {
        throw new Error('appointmentDate cannot be in the past');
      }
      return true;
    }),

  body('appointmentTime')
    .trim()
    .notEmpty()
    .withMessage('appointmentTime is required')
    .matches(/^([01]\d|2[0-3]):([0-5]\d)$/)
    .withMessage('appointmentTime must be in HH:mm 24-hour format'),

  body('notes')
    .optional()
    .trim()
    .isLength({ max: 500 })
    .withMessage('notes cannot exceed 500 characters'),

  body('cancellationReason')
    .optional()
    .trim()
    .isLength({ max: 500 })
    .withMessage('cancellationReason cannot exceed 500 characters'),

  body('reason')
    .optional()
    .trim()
    .isLength({ max: 500 })
    .withMessage('reason cannot exceed 500 characters')
];

const updateAppointmentValidator = [
  param('id').trim().notEmpty().withMessage('Appointment ID is required'),

  body('appointmentStatus')
    .optional({ checkFalsy: true })
    .toUpperCase()
    .isIn(APPOINTMENT_STATUSES)
    .withMessage(`appointmentStatus must be one of: ${APPOINTMENT_STATUSES.join(', ')}`),

  body('status')
    .optional({ checkFalsy: true })
    .toUpperCase()
    .isIn(APPOINTMENT_STATUSES)
    .withMessage(`status must be one of: ${APPOINTMENT_STATUSES.join(', ')}`),

  body('appointmentDate')
    .optional({ checkFalsy: true })
    .isISO8601()
    .withMessage('appointmentDate must be a valid ISO date'),

  body('appointmentTime')
    .optional({ checkFalsy: true })
    .trim()
    .matches(/^([01]\d|2[0-3]):([0-5]\d)$/)
    .withMessage('appointmentTime must be in HH:mm 24-hour format'),

  body('notes')
    .optional()
    .trim()
    .isLength({ max: 500 })
    .withMessage('notes cannot exceed 500 characters'),

  body('cancellationReason')
    .optional()
    .trim()
    .isLength({ max: 500 })
    .withMessage('cancellationReason cannot exceed 500 characters'),

  body('reason')
    .optional()
    .trim()
    .isLength({ max: 500 })
    .withMessage('reason cannot exceed 500 characters')
];

module.exports = {
  APPOINTMENT_STATUSES,
  createAppointmentValidator,
  updateAppointmentValidator
};
