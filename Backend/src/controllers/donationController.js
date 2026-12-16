const donationService = require('../services/donationService');
const { sendSuccess, sendCreated, sendBadRequest, sendForbidden } = require('../utils/response');
const { ROLES, isPublicRole, isAuthorizedForBloodBank } = require('../middleware/roleMiddleware');

const createDonation = async (req, res, next) => {
  try {
    let donorId = req.body.donor_id || req.body.donorId;

    if (isPublicRole(req.user.role)) {
      donorId = String(req.user.id);
    } else if (!donorId) {
      return sendBadRequest(res, 'donorId is required when creating a donation as staff/admin');
    }

    const donation = await donationService.createDonation(
      {
        ...req.body,
        donorId: String(donorId)
      },
      req.user
    );

    return sendCreated(res, 'Donation registered successfully', donation);
  } catch (error) {
    next(error);
  }
};

const getDonations = async (req, res, next) => {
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

    const donations = await donationService.getDonations(filters);
    return sendSuccess(res, 'Donations retrieved successfully', donations);
  } catch (error) {
    next(error);
  }
};

const getDonationById = async (req, res, next) => {
  try {
    const { id } = req.params;
    const donation = await donationService.getDonationById(id);

    if (isPublicRole(req.user.role)) {
      const userUid = String(req.user.id);
      if (String(donation.donorId) !== userUid && String(donation.donor_id) !== userUid) {
        return sendForbidden(res, 'You are not authorized to view this donation');
      }
    } else if (req.user.role === ROLES.STAFF || req.user.role === ROLES.BLOOD_BANK) {
      if (!isAuthorizedForBloodBank(req.user, donation.bloodBankId)) {
        return sendForbidden(res, 'You are not authorized to view donations for this blood bank');
      }
    }

    return sendSuccess(res, 'Donation details retrieved successfully', donation);
  } catch (error) {
    next(error);
  }
};

const updateDonation = async (req, res, next) => {
  try {
    const { id } = req.params;
    const updated = await donationService.updateDonation(id, req.body, req.user);
    return sendSuccess(res, 'Donation updated successfully', updated);
  } catch (error) {
    next(error);
  }
};

const acknowledgeDonation = async (req, res, next) => {
  try {
    const { id } = req.params;
    const updated = await donationService.acknowledgeDonation(id, req.user);
    return sendSuccess(res, 'Donation record acknowledged', updated);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  createDonation,
  getDonations,
  getDonationById,
  updateDonation,
  acknowledgeDonation
};
