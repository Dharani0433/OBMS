const donationService = require('../services/donationService');
const { sendSuccess, sendCreated, sendBadRequest, sendForbidden } = require('../utils/response');

/**
 * Create a new blood donation
 */
const createDonation = async (req, res, next) => {
  try {
    let donorId = req.body.donor_id || req.body.donorId;

    // If caller is DONOR, enforce donorId to match their own authenticated account
    if (req.user.role === 'DONOR') {
      donorId = String(req.user.id);
    } else if (!donorId) {
      return sendBadRequest(res, 'donorId is required when creating a donation as staff/admin');
    }

    const donation = await donationService.createDonation({
      ...req.body,
      donorId: String(donorId)
    });

    return sendCreated(res, 'Donation registered successfully', donation);
  } catch (error) {
    next(error);
  }
};

/**
 * Get all donations (filtered by role permissions)
 */
const getDonations = async (req, res, next) => {
  try {
    const filters = { ...req.query };

    // Donors only see their own donations
    if (req.user.role === 'DONOR') {
      filters.donorId = String(req.user.id);
    }

    const donations = await donationService.getDonations(filters);
    return sendSuccess(res, 'Donations retrieved successfully', donations);
  } catch (error) {
    next(error);
  }
};

/**
 * Get donation by ID
 */
const getDonationById = async (req, res, next) => {
  try {
    const { id } = req.params;
    const donation = await donationService.getDonationById(id);

    // If caller is DONOR, verify ownership
    if (req.user.role === 'DONOR') {
      const userUid = String(req.user.id);
      if (String(donation.donorId) !== userUid && String(donation.donor_id) !== userUid) {
        return sendForbidden(res, 'You are not authorized to view this donation');
      }
    }

    return sendSuccess(res, 'Donation details retrieved successfully', donation);
  } catch (error) {
    next(error);
  }
};

/**
 * Update donation (status, units, notes)
 * Marking COMPLETED triggers inventory addition transaction
 */
const updateDonation = async (req, res, next) => {
  try {
    const { id } = req.params;
    const updated = await donationService.updateDonation(id, req.body);
    return sendSuccess(res, 'Donation updated successfully', updated);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  createDonation,
  getDonations,
  getDonationById,
  updateDonation
};
