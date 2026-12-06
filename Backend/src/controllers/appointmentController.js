const appointmentService = require('../services/appointmentService');
const { sendSuccess, sendCreated, sendBadRequest, sendForbidden } = require('../utils/response');
const { ROLES, isPublicRole, isAuthorizedForBloodBank } = require('../middleware/roleMiddleware');

const createAppointment = async (req, res, next) => {
  try {
    let donorId = req.body.donorId || req.body.donor_id;

    if (isPublicRole(req.user.role)) {
      donorId = String(req.user.id);
    } else if (!donorId) {
      return sendBadRequest(res, 'donorId is required');
    }

    const appt = await appointmentService.createAppointment(
      {
        donorId: String(donorId),
        bloodBankId: req.body.bloodBankId || req.body.blood_bank_id,
        appointmentDate: req.body.appointmentDate,
        appointmentTime: req.body.appointmentTime,
        notes: req.body.notes
      },
      req.user
    );

    return sendCreated(res, 'Appointment booked successfully', appt);
  } catch (error) {
    next(error);
  }
};

const getAppointments = async (req, res, next) => {
  try {
    const filters = { ...req.query };

    if (isPublicRole(req.user.role)) {
      filters.donorId = String(req.user.id);
    } else if (req.user.role === ROLES.STAFF || req.user.role === ROLES.BLOOD_BANK) {
      if (!req.user.bloodBankId) {
        return sendForbidden(res, 'Staff account is not assigned to a blood bank.');
      }
      filters.bloodBankId = String(req.user.bloodBankId);
    }

    const appointments = await appointmentService.getAppointments(filters);
    return sendSuccess(res, 'Appointments retrieved successfully', appointments);
  } catch (error) {
    next(error);
  }
};

const getAppointmentById = async (req, res, next) => {
  try {
    const { id } = req.params;
    const appt = await appointmentService.getAppointmentById(id);

    if (isPublicRole(req.user.role) && String(appt.donorId) !== String(req.user.id)) {
      return sendForbidden(res, 'You are not authorized to view this appointment');
    }

    if (req.user.role === ROLES.STAFF || req.user.role === ROLES.BLOOD_BANK) {
      if (!isAuthorizedForBloodBank(req.user, appt.bloodBankId)) {
        return sendForbidden(res, 'You are not authorized to view appointments for this blood bank');
      }
    }

    return sendSuccess(res, 'Appointment details retrieved successfully', appt);
  } catch (error) {
    next(error);
  }
};

const updateAppointment = async (req, res, next) => {
  try {
    const { id } = req.params;
    const updated = await appointmentService.updateAppointment(id, req.body, req.user);
    return sendSuccess(res, 'Appointment updated successfully', updated);
  } catch (error) {
    next(error);
  }
};

const cancelAppointment = async (req, res, next) => {
  try {
    const { id } = req.params;
    const reason = (req.body && (req.body.cancellationReason || req.body.reason)) || '';
    const cancelled = await appointmentService.cancelAppointment(id, req.user, reason);
    return sendSuccess(res, 'Appointment cancelled successfully', cancelled);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  createAppointment,
  getAppointments,
  getAppointmentById,
  updateAppointment,
  cancelAppointment
};
