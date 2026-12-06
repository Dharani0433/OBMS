const express = require('express');
const router = express.Router();
const appointmentController = require('../controllers/appointmentController');
const authMiddleware = require('../middleware/authMiddleware');
const {
  requireRole,
  requireVerifiedPrivilege,
  PUBLIC_ROLES,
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
  requireRole([...PUBLIC_ROLES, ...BLOOD_BANK_OPERATORS]),
  requireVerifiedPrivilege,
  createAppointmentValidator,
  validate,
  appointmentController.createAppointment
);

router.get(
  '/',
  requireRole([...PUBLIC_ROLES, ...BLOOD_BANK_OPERATORS]),
  appointmentController.getAppointments
);

router.get(
  '/:id',
  requireRole([...PUBLIC_ROLES, ...BLOOD_BANK_OPERATORS]),
  appointmentController.getAppointmentById
);

router.put(
  '/:id',
  requireRole([...PUBLIC_ROLES, ...BLOOD_BANK_OPERATORS]),
  requireVerifiedPrivilege,
  updateAppointmentValidator,
  validate,
  appointmentController.updateAppointment
);

router.delete(
  '/:id',
  requireRole([...PUBLIC_ROLES, ...BLOOD_BANK_OPERATORS]),
  requireVerifiedPrivilege,
  appointmentController.cancelAppointment
);

module.exports = router;
