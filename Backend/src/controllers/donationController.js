const donationService = require('../services/donationService');
const { sendSuccess, sendCreated, sendBadRequest, sendForbidden } = require('../utils/response');
const { query } = require('../config/database');

/**
 * Create a new blood donation
 */
const createDonation = async (req, res, next) => {
  try {
    let donorId = req.body.donor_id;

    // If caller is DONOR, enforce donor_id to match their own account
    if (req.user.role === 'DONOR') {
      const donorRecord = await query('SELECT id FROM donors WHERE user_id = ? LIMIT 1', [req.user.id]);
      donorId = donorRecord.length > 0 ? donorRecord[0].id : req.user.id;
    } else if (!donorId) {
      return sendBadRequest(res, 'donor_id is required when creating a donation as staff/admin');
    }

    const donation = await donationService.createDonation({
      ...req.body,
      donor_id: donorId
    });

    return sendCreated(res, 'Donation appointment registered successfully', donation);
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
      filters.donorId = req.user.id;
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
      if (donation.donor_id !== req.user.id) {
        // Also check if donor_id matches donors.id for this user
        const donorRows = await query('SELECT id FROM donors WHERE user_id = ?', [req.user.id]);
        const userDonorId = donorRows.length > 0 ? donorRows[0].id : null;
        if (donation.donor_id !== userDonorId) {
          return sendForbidden(res, 'You are not authorized to view this donation');
        }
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
