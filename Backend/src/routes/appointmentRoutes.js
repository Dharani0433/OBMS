const express = require('express');
const router = express.Router();
const appointmentController = require('../controllers/appointmentController');
const authMiddleware = require('../middleware/authMiddleware');
const {
  requireRole,
  requireVerifiedPrivilege,
  ROLES,
  BLOOD_BANK_OPERATORS
} = require('../middleware/roleMiddleware');
const validate = require('../middleware/validationMiddleware');
const {
  createAppointmentValidator,
  updateAppointmentValidator
} = require('../validators/appointmentValidator');

router.use(authMiddleware);

router.post(
  '/',
  requireRole([ROLES.DONOR, ...BLOOD_BANK_OPERATORS]),
  requireVerifiedPrivilege,
  createAppointmentValidator,
  validate,
  appointmentController.createAppointment
);

router.get(
  '/',
  requireRole([ROLES.DONOR, ...BLOOD_BANK_OPERATORS]),
  appointmentController.getAppointments
);

router.get(
  '/:id',
  requireRole([ROLES.DONOR, ...BLOOD_BANK_OPERATORS]),
  appointmentController.getAppointmentById
);

router.put(
  '/:id',
  requireRole([ROLES.DONOR, ...BLOOD_BANK_OPERATORS]),
  requireVerifiedPrivilege,
  updateAppointmentValidator,
  validate,
  appointmentController.updateAppointment
);

router.delete(
  '/:id',
  requireRole([ROLES.DONOR, ...BLOOD_BANK_OPERATORS]),
  requireVerifiedPrivilege,
  appointmentController.cancelAppointment
);

module.exports = router;
