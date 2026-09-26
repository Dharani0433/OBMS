const { admin, db } = require('../config/firebase');
const { sendSuccess, sendNotFound } = require('../utils/response');
const { checkDonorEligibility, getDonations } = require('../services/donationService');
const { toIsoString } = require('../services/authService');

/**
 * Get profile of the authenticated donor
 */
const getDonorProfile = async (req, res, next) => {
  try {
    const userId = String(req.user.id);

    const userDoc = await db.collection('users').doc(userId).get();
    if (!userDoc.exists) {
      return sendNotFound(res, 'User profile not found');
    }

    const userData = userDoc.data();
    let donorData = {};
    const donorDoc = await db.collection('donors').doc(userId).get();

    if (donorDoc.exists) {
      donorData = donorDoc.data();
    }

    const profile = {
      userId,
      user_id: userId,
      donorId: userId,
      donor_id: userId,
      name: userData.name,
      email: userData.email,
      phone: userData.phone,
      role: userData.role,
      bloodGroup: donorData.bloodGroup || null,
      blood_group: donorData.bloodGroup || null,
      weightKg: donorData.weightKg || null,
      isEligible: donorData.isEligible !== false,
      medicalNotes: donorData.medicalNotes || null,
      totalDonations: donorData.totalDonations || 0,
      lastDonationDate: toIsoString(donorData.lastDonationDate),
      last_donation_date: toIsoString(donorData.lastDonationDate),
      dateOfBirth: toIsoString(userData.dateOfBirth),
      date_of_birth: toIsoString(userData.dateOfBirth),
      gender: userData.gender || null,
      address: userData.address || null,
      city: userData.address && typeof userData.address === 'object' ? userData.address.city : null,
      state: userData.address && typeof userData.address === 'object' ? userData.address.state : null,
      pincode: userData.address && typeof userData.address === 'object' ? userData.address.pincode : null,
      createdAt: toIsoString(donorData.createdAt || userData.createdAt),
      updatedAt: toIsoString(donorData.updatedAt || userData.updatedAt)
    };

    return sendSuccess(res, 'Donor profile retrieved successfully', profile);
  } catch (error) {
    next(error);
  }
};

/**
 * Update authenticated donor profile
 */
const updateDonorProfile = async (req, res, next) => {
  try {
    const userId = String(req.user.id);
    const {
      name,
      phone,
      bloodGroup,
      blood_group,
      weightKg,
      medicalNotes,
      preferredBloodBankId,
      dateOfBirth,
      date_of_birth,
      gender,
      address,
      city,
      state,
      pincode
    } = req.body;

    const chosenBloodGroup = bloodGroup || blood_group;
    const chosenDob = dateOfBirth || date_of_birth;
    const now = admin.firestore.Timestamp.now();

    // 1. Update users document if user fields provided
    const userUpdates = { updatedAt: now };
    if (name) userUpdates.name = name.trim();
    if (phone) userUpdates.phone = phone.trim();
    if (gender) userUpdates.gender = String(gender).toUpperCase();
    if (chosenDob) userUpdates.dateOfBirth = admin.firestore.Timestamp.fromDate(new Date(chosenDob));

    let addressObj = typeof address === 'object' ? address : (address ? { street: address } : null);
    if (city || state || pincode) {
      addressObj = addressObj || {};
      if (city) addressObj.city = city.trim();
      if (state) addressObj.state = state.trim();
      if (pincode) addressObj.pincode = String(pincode).trim();
    }
    if (addressObj) userUpdates.address = addressObj;

    const userRef = db.collection('users').doc(userId);
    await userRef.set(userUpdates, { merge: true });

    // 2. Update/create donors document
    const donorRef = db.collection('donors').doc(userId);
    const donorDoc = await donorRef.get();

    const donorUpdates = {
      userId,
      donorId: userId,
      updatedAt: now
    };

    if (chosenBloodGroup) donorUpdates.bloodGroup = chosenBloodGroup.toUpperCase();
    if (weightKg !== undefined) donorUpdates.weightKg = Number(weightKg);
    if (medicalNotes !== undefined) donorUpdates.medicalNotes = medicalNotes;
    if (preferredBloodBankId !== undefined) donorUpdates.preferredBloodBankId = preferredBloodBankId;

    if (!donorDoc.exists) {
      donorUpdates.createdAt = now;
      donorUpdates.isEligible = true;
      donorUpdates.totalDonations = 0;
      donorUpdates.lastDonationDate = null;
      donorUpdates.isActive = true;
      await donorRef.set(donorUpdates);
    } else {
      await donorRef.update(donorUpdates);
    }

    // Return the updated full donor profile
    const updatedUser = (await userRef.get()).data();
    const updatedDonor = (await donorRef.get()).data();

    const result = {
      userId,
      user_id: userId,
      donorId: userId,
      donor_id: userId,
      name: updatedUser.name,
      email: updatedUser.email,
      phone: updatedUser.phone,
      role: updatedUser.role,
      bloodGroup: updatedDonor.bloodGroup || null,
      blood_group: updatedDonor.bloodGroup || null,
      weightKg: updatedDonor.weightKg || null,
      isEligible: updatedDonor.isEligible !== false,
      medicalNotes: updatedDonor.medicalNotes || null,
      totalDonations: updatedDonor.totalDonations || 0,
      lastDonationDate: toIsoString(updatedDonor.lastDonationDate),
      last_donation_date: toIsoString(updatedDonor.lastDonationDate),
      dateOfBirth: toIsoString(updatedUser.dateOfBirth),
      gender: updatedUser.gender,
      address: updatedUser.address,
      updatedAt: toIsoString(now)
    };

    return sendSuccess(res, 'Donor profile updated successfully', result);
  } catch (error) {
    next(error);
  }
};

/**
 * Get donations of the authenticated donor
 */
const getDonorDonations = async (req, res, next) => {
  try {
    const userId = String(req.user.id);
    const donations = await getDonations({ donorId: userId });
    return sendSuccess(res, 'Donor donations retrieved successfully', donations);
  } catch (error) {
    next(error);
  }
};

/**
 * Get donation eligibility of the authenticated donor
 */
const getDonorEligibility = async (req, res, next) => {
  try {
    const userId = String(req.user.id);
    const eligibility = await checkDonorEligibility(userId);
    return sendSuccess(res, 'Donor eligibility status retrieved', eligibility);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getDonorProfile,
  updateDonorProfile,
  getDonorDonations,
  getDonorEligibility
};
