const { admin, db, assertDatabaseAvailable } = require('../config/firebase');
const { sendSuccess, sendBadRequest, sendNotFound, sendForbidden } = require('../utils/response');
const { checkDonorEligibility, getDonations } = require('../services/donationService');
const { toIsoString } = require('../services/authService');
const { ROLES, isPublicRole } = require('../middleware/roleMiddleware');
const { recordAuditLog } = require('../services/auditService');

/**
 * Resolve target donorId: public users can only ever access their own ID.
 */
const resolveAuthorizedDonorId = (req) => {
  if (isPublicRole(req.user.role)) {
    if (req.query.donorId && String(req.query.donorId) !== String(req.user.id)) {
      return null;
    }
    return String(req.user.id);
  }
  return String(req.query.donorId || req.user.id);
};

const getDonorProfile = async (req, res, next) => {
  try {
    assertDatabaseAvailable();
    const targetId = resolveAuthorizedDonorId(req);
    if (!targetId) {
      return sendForbidden(res, 'Donors can access only their own profile.');
    }

    const [userDoc, donorDoc] = await Promise.all([
      db.collection('users').doc(targetId).get(),
      db.collection('donors').doc(targetId).get()
    ]);
    if (!userDoc.exists) {
      return sendNotFound(res, 'User profile not found');
    }

    const userData = userDoc.data();
    const donorData = donorDoc.exists ? donorDoc.data() : {};

    const profile = {
      userId: targetId,
      user_id: targetId,
      donorId: targetId,
      donor_id: targetId,
      name: userData.name,
      email: userData.email,
      phone: userData.phone,
      role: userData.role,
      hasDonorProfile: Boolean(donorDoc.exists),
      donorProfileCompleted: Boolean(donorDoc.exists && donorData.bloodGroup),
      bloodGroup: donorData.bloodGroup || userData.bloodGroup || null,
      blood_group: donorData.bloodGroup || userData.bloodGroup || null,
      weightKg: donorData.weightKg || null,
      isEligible: donorDoc.exists ? donorData.isEligible !== false : false,
      preliminaryOnly: true,
      clinicalClearanceRequired: true,
      disclaimer:
        'Preliminary profile record only. In-person clinical screening at a verified blood bank determines final donation eligibility.',
      medicalNotes: donorData.medicalNotes || null,
      totalDonations: donorData.totalDonations || 0,
      lastDonationDate: toIsoString(donorData.lastDonationDate),
      last_donation_date: toIsoString(donorData.lastDonationDate),
      preferredBloodBankId: donorData.preferredBloodBankId || null,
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

const updateDonorProfile = async (req, res, next) => {
  try {
    assertDatabaseAvailable();
    const targetId = resolveAuthorizedDonorId(req);
    if (!targetId) {
      return sendForbidden(res, 'Donors can update only their own profile.');
    }

    const isClinicalStaff =
      req.user.role === ROLES.ADMIN ||
      req.user.role === ROLES.STAFF ||
      req.user.role === ROLES.BLOOD_BANK;

    // Prevent donors from self-modifying clinical clearance fields
    if (
      !isClinicalStaff &&
      (req.body.medicalNotes !== undefined ||
        req.body.isEligible !== undefined ||
        req.body.totalDonations !== undefined ||
        req.body.lastDonationDate !== undefined)
    ) {
      return sendForbidden(
        res,
        'Medical screening notes and clinical eligibility flags can only be updated by authorized blood bank personnel.'
      );
    }

    const {
      name,
      phone,
      bloodGroup,
      blood_group,
      weightKg,
      medicalNotes,
      isEligible,
      preferredBloodBankId,
      dateOfBirth,
      date_of_birth,
      gender,
      address,
      city,
      state,
      pincode
    } = req.body;

    const userRef = db.collection('users').doc(targetId);
    const existingUserDoc = await userRef.get();
    if (!existingUserDoc.exists) {
      return sendNotFound(res, 'Donor user record not found');
    }

    const chosenBloodGroup = bloodGroup || blood_group;
    const chosenDob = dateOfBirth || date_of_birth;
    const now = admin.firestore.Timestamp.now();

    const userUpdates = { updatedAt: now };
    if (name) userUpdates.name = name.trim();
    if (phone) userUpdates.phone = phone.trim();
    if (gender) userUpdates.gender = String(gender).toUpperCase();
    if (chosenDob) userUpdates.dateOfBirth = admin.firestore.Timestamp.fromDate(new Date(chosenDob));

    let addressObj =
      typeof address === 'object' ? address : address ? { street: address } : null;
    if (city || state || pincode) {
      addressObj = addressObj || {};
      if (city) addressObj.city = city.trim();
      if (state) addressObj.state = state.trim();
      if (pincode) addressObj.pincode = String(pincode).trim();
    }
    if (addressObj) userUpdates.address = addressObj;

    await userRef.set(userUpdates, { merge: true });

    const donorRef = db.collection('donors').doc(targetId);
    const donorDoc = await donorRef.get();

    const donorUpdates = {
      userId: targetId,
      donorId: targetId,
      updatedAt: now
    };

    if (chosenBloodGroup) donorUpdates.bloodGroup = chosenBloodGroup.toUpperCase();
    if (weightKg !== undefined) donorUpdates.weightKg = Number(weightKg);
    if (preferredBloodBankId !== undefined) donorUpdates.preferredBloodBankId = preferredBloodBankId;

    if (isClinicalStaff) {
      if (medicalNotes !== undefined) donorUpdates.medicalNotes = medicalNotes;
      if (isEligible !== undefined) donorUpdates.isEligible = Boolean(isEligible);
    }

    if (!donorDoc.exists) {
      if (!chosenBloodGroup) {
        return sendBadRequest(res, 'Blood group is required to complete your donor profile.');
      }
      donorUpdates.createdAt = now;
      donorUpdates.isEligible = isClinicalStaff && isEligible !== undefined ? Boolean(isEligible) : true;
      donorUpdates.clinicalClearanceRequired = true;
      donorUpdates.totalDonations = 0;
      donorUpdates.lastDonationDate = null;
      donorUpdates.isActive = true;
      await donorRef.set(donorUpdates);
    } else {
      await donorRef.update(donorUpdates);
    }

    await recordAuditLog({
      userId: req.user.id,
      action: 'UPDATE_DONOR_PROFILE',
      entity: 'donors',
      entityId: targetId,
      metadata: { updatedByRole: req.user.role }
    });

    const updatedUser = (await userRef.get()).data();
    const updatedDonor = (await donorRef.get()).data();

    const result = {
      userId: targetId,
      user_id: targetId,
      donorId: targetId,
      donor_id: targetId,
      name: updatedUser.name,
      email: updatedUser.email,
      phone: updatedUser.phone,
      role: updatedUser.role,
      hasDonorProfile: true,
      donorProfileCompleted: Boolean(updatedDonor.bloodGroup),
      clinicalClearanceRequired: true,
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

const getDonorDonations = async (req, res, next) => {
  try {
    const targetId = resolveAuthorizedDonorId(req);
    if (!targetId) {
      return sendForbidden(res, 'Donors can access only their own donation history.');
    }
    const filters = { donorId: targetId };
    if (req.user.role === ROLES.STAFF || req.user.role === ROLES.BLOOD_BANK) {
      if (!req.user.bloodBankId) {
        return sendForbidden(res, 'Staff account is not assigned to a blood bank.');
      }
      filters.bloodBankId = req.user.bloodBankId;
    }
    const donations = await getDonations(filters);
    return sendSuccess(res, 'Donor donations retrieved successfully', donations);
  } catch (error) {
    next(error);
  }
};

const getDonorEligibility = async (req, res, next) => {
  try {
    const targetId = resolveAuthorizedDonorId(req);
    if (!targetId) {
      return sendForbidden(res, 'Donors can check only their own eligibility.');
    }
    const eligibility = await checkDonorEligibility(targetId);
    return sendSuccess(res, 'Donor preliminary eligibility status retrieved', eligibility);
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
