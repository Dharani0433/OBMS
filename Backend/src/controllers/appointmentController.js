const appointmentService = require('../services/appointmentService');
const { sendSuccess, sendCreated, sendBadRequest, sendForbidden } = require('../utils/response');

/**
 * Create a new appointment
 */
const createAppointment = async (req, res, next) => {
  try {
    let donorId = req.body.donorId || req.body.donor_id;

    if (req.user.role === 'DONOR') {
      donorId = String(req.user.id);
    } else if (!donorId) {
      return sendBadRequest(res, 'donorId is required');
    }

    const appt = await appointmentService.createAppointment({
      ...req.body,
      donorId: String(donorId)
    });

    return sendCreated(res, 'Appointment booked successfully', appt);
  } catch (error) {
    next(error);
  }
};

/**
 * Get appointments (role filtered)
 */
const getAppointments = async (req, res, next) => {
  try {
    const filters = { ...req.query };

    // Donors only see their own appointments
    if (req.user.role === 'DONOR') {
      filters.donorId = String(req.user.id);
    }

    const appointments = await appointmentService.getAppointments(filters);
    return sendSuccess(res, 'Appointments retrieved successfully', appointments);
  } catch (error) {
    next(error);
  }
};

/**
 * Get appointment by ID
 */
const getAppointmentById = async (req, res, next) => {
  try {
    const { id } = req.params;
    const appt = await appointmentService.getAppointmentById(id);

    if (req.user.role === 'DONOR' && String(appt.donorId) !== String(req.user.id)) {
      return sendForbidden(res, 'You are not authorized to view this appointment');
    }

    return sendSuccess(res, 'Appointment details retrieved successfully', appt);
  } catch (error) {
    next(error);
  }
};

/**
 * Update appointment
 */
const updateAppointment = async (req, res, next) => {
  try {
    const { id } = req.params;
    const existing = await appointmentService.getAppointmentById(id);

    if (req.user.role === 'DONOR' && String(existing.donorId) !== String(req.user.id)) {
      return sendForbidden(res, 'You are not authorized to modify this appointment');
    }

    const updated = await appointmentService.updateAppointment(id, req.body);
    return sendSuccess(res, 'Appointment updated successfully', updated);
  } catch (error) {
    next(error);
  }
};

/**
 * Cancel appointment
 */
const cancelAppointment = async (req, res, next) => {
  try {
    const { id } = req.params;
    const existing = await appointmentService.getAppointmentById(id);

    if (req.user.role === 'DONOR' && String(existing.donorId) !== String(req.user.id)) {
      return sendForbidden(res, 'You are not authorized to cancel this appointment');
    }

    const cancelled = await appointmentService.cancelAppointment(id);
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
