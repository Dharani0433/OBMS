const { admin, db } = require('../config/firebase');
const { sendSuccess, sendNotFound } = require('../utils/response');
const { getBloodRequests } = require('../services/bloodRequestService');
const { toIsoString } = require('../services/authService');

/**
 * Get profile of authenticated recipient
 * Note: Under the OBMS Firestore schema, recipients are modeled directly as users with role='RECIPIENT'
 */
const getRecipientProfile = async (req, res, next) => {
  try {
    const userId = String(req.user.id);
    const userDoc = await db.collection('users').doc(userId).get();

    if (!userDoc.exists) {
      return sendNotFound(res, 'Recipient profile not found');
    }

    const userData = userDoc.data();
    const city = userData.address && typeof userData.address === 'object' ? userData.address.city : null;
    const state = userData.address && typeof userData.address === 'object' ? userData.address.state : null;
    const pincode = userData.address && typeof userData.address === 'object' ? userData.address.pincode : null;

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

/**
 * Update authenticated recipient profile in Firestore users collection
 */
const updateRecipientProfile = async (req, res, next) => {
  try {
    const userId = String(req.user.id);
    const {
      name,
      phone,
      dateOfBirth,
      gender,
      address,
      city,
      state,
      pincode
    } = req.body;

    const userRef = db.collection('users').doc(userId);
    const userDoc = await userRef.get();

    if (!userDoc.exists) {
      return sendNotFound(res, 'Recipient profile not found');
    }

    const now = admin.firestore.Timestamp.now();
    const updates = { updatedAt: now };

    if (name) updates.name = name.trim();
    if (phone) updates.phone = phone.trim();
    if (gender) updates.gender = String(gender).toUpperCase();
    if (dateOfBirth) updates.dateOfBirth = admin.firestore.Timestamp.fromDate(new Date(dateOfBirth));

    let addressObj = typeof address === 'object' ? address : (address ? { street: address } : null);
    if (city || state || pincode) {
      addressObj = addressObj || {};
      if (city) addressObj.city = city.trim();
      if (state) addressObj.state = state.trim();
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

/**
 * Get blood requests created by the authenticated recipient
 */
const getRecipientRequests = async (req, res, next) => {
  try {
    const userId = String(req.user.id);
    const requests = await getBloodRequests({ requesterId: userId, recipientId: userId });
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
