const { admin, db, assertDatabaseAvailable } = require('../config/firebase');
const { sendSuccess, sendNotFound, sendBadRequest, sendForbidden } = require('../utils/response');
const { getBloodRequests } = require('../services/bloodRequestService');
const { toIsoString } = require('../services/authService');
const { ROLES, isPublicRole } = require('../middleware/roleMiddleware');

const resolveAuthorizedRecipientId = (req) => {
  if (isPublicRole(req.user.role) || req.user.role === ROLES.HOSPITAL) {
    if (req.query.recipientId && String(req.query.recipientId) !== String(req.user.id)) {
      return null;
    }
    return String(req.user.id);
  }
  return String(req.query.recipientId || req.user.id);
};

const getRecipientProfile = async (req, res, next) => {
  try {
    assertDatabaseAvailable();
    const userId = resolveAuthorizedRecipientId(req);
    if (!userId) {
      return sendForbidden(res, 'Recipients can access only their own profile.');
    }

    const userDoc = await db.collection('users').doc(userId).get();
    if (!userDoc.exists) {
      return sendNotFound(res, 'Recipient profile not found');
    }

    const userData = userDoc.data();
    const city =
      userData.address && typeof userData.address === 'object' ? userData.address.city : null;
    const state =
      userData.address && typeof userData.address === 'object' ? userData.address.state : null;
    const pincode =
      userData.address && typeof userData.address === 'object' ? userData.address.pincode : null;

    const profile = {
      userId,
      user_id: userId,
      recipientId: userId,
      recipient_id: userId,
      name: userData.name,
      email: userData.email,
      phone: userData.phone,
      role: userData.role,
      dateOfBirth: toIsoString(userData.dateOfBirth),
      gender: userData.gender || null,
      address: userData.address || null,
      city: city || null,
      state: state || null,
      pincode: pincode || null,
      isActive: userData.isActive !== false,
      createdAt: toIsoString(userData.createdAt),
      updatedAt: toIsoString(userData.updatedAt)
    };

    return sendSuccess(res, 'Recipient profile retrieved successfully', profile);
  } catch (error) {
    next(error);
  }
};

const updateRecipientProfile = async (req, res, next) => {
  try {
    assertDatabaseAvailable();
    const userId = resolveAuthorizedRecipientId(req);
    if (!userId) {
      return sendForbidden(res, 'Recipients can modify only their own profile.');
    }

    if (
      req.body.role !== undefined ||
      req.body.isActive !== undefined ||
      req.body.isVerified !== undefined
    ) {
      return sendBadRequest(res, 'Role or account status cannot be changed via profile update');
    }

    const { name, phone, dateOfBirth, gender, address, city, state, pincode } = req.body;

    const userRef = db.collection('users').doc(userId);
    const userDoc = await userRef.get();

    if (!userDoc.exists) {
      return sendNotFound(res, 'Recipient profile not found');
    }

    const now = admin.firestore.Timestamp.now();
    const updates = { updatedAt: now };

    if (name) updates.name = String(name).trim();
    if (phone) updates.phone = String(phone).trim();
    if (gender) updates.gender = String(gender).toUpperCase();
    if (dateOfBirth) {
      updates.dateOfBirth = admin.firestore.Timestamp.fromDate(new Date(dateOfBirth));
    }

    let addressObj =
      typeof address === 'object' ? address : address ? { street: address } : null;
    if (city || state || pincode) {
      addressObj = addressObj || {};
      if (city) addressObj.city = String(city).trim();
      if (state) addressObj.state = String(state).trim();
      if (pincode) addressObj.pincode = String(pincode).trim();
    }
    if (addressObj) updates.address = addressObj;

    await userRef.update(updates);

    const updated = (await userRef.get()).data();

    return sendSuccess(res, 'Recipient profile updated successfully', {
      userId,
      user_id: userId,
      recipientId: userId,
      recipient_id: userId,
      name: updated.name,
      email: updated.email,
      phone: updated.phone,
      role: updated.role,
      dateOfBirth: toIsoString(updated.dateOfBirth),
      gender: updated.gender,
      address: updated.address,
      updatedAt: toIsoString(now)
    });
  } catch (error) {
    next(error);
  }
};

const getRecipientRequests = async (req, res, next) => {
  try {
    const userId = resolveAuthorizedRecipientId(req);
    if (!userId) {
      return sendForbidden(res, 'Recipients can access only their own blood requests.');
    }
    const filters = {};
    if (req.user.role === ROLES.STAFF || req.user.role === ROLES.BLOOD_BANK) {
      if (!req.user.bloodBankId) {
        return sendForbidden(res, 'Staff account is not assigned to a blood bank.');
      }
      filters.bloodBankId = req.user.bloodBankId;
      if (req.query.recipientId) filters.requesterId = String(req.query.recipientId);
    } else {
      filters.requesterId = userId;
      filters.recipientId = userId;
    }
    const requests = await getBloodRequests(filters);
    return sendSuccess(res, 'Recipient blood requests retrieved successfully', requests);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getRecipientProfile,
  updateRecipientProfile,
  getRecipientRequests
};
