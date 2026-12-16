const { admin, db, assertDatabaseAvailable } = require('../config/firebase');
const { sendSuccess, sendBadRequest, sendNotFound } = require('../utils/response');
const { getUserProfile, deactivateUserAccount } = require('../services/authService');
const { sanitizeNotificationPreferences } = require('../services/notificationService');

const getProfile = async (req, res, next) => {
  try {
    const user = await getUserProfile(req.user.id);
    return sendSuccess(res, 'User profile retrieved successfully', user);
  } catch (error) {
    next(error);
  }
};

const updateProfile = async (req, res, next) => {
  try {
    assertDatabaseAvailable();
    const userId = req.user.id;
    const { name, phone, address, dateOfBirth, gender, profileImageUrl, notificationPreferences } = req.body;

    // Prevent unauthorized privilege or status manipulation
    if (
      req.body.role !== undefined ||
      req.body.isActive !== undefined ||
      req.body.isVerified !== undefined ||
      req.body.bloodBankId !== undefined ||
      req.body.tokenVersion !== undefined ||
      req.body.passwordHash !== undefined
    ) {
      return sendBadRequest(
        res,
        'Role, verification, and account status fields cannot be modified via profile update'
      );
    }

    const userRef = db.collection('users').doc(String(userId));
    const userDoc = await userRef.get();

    if (!userDoc.exists) {
      return sendNotFound(res, 'User profile not found');
    }

    const updates = {
      updatedAt: admin.firestore.Timestamp.now()
    };

    if (name) updates.name = String(name).trim();
    if (phone) updates.phone = String(phone).trim();
    if (profileImageUrl !== undefined) updates.profileImageUrl = profileImageUrl;
    if (gender) updates.gender = String(gender).toUpperCase();
    if (dateOfBirth) {
      updates.dateOfBirth = admin.firestore.Timestamp.fromDate(new Date(dateOfBirth));
    }
    if (address !== undefined) {
      updates.address = typeof address === 'object' ? address : { street: address };
    }
    if (notificationPreferences && typeof notificationPreferences === 'object') {
      updates.notificationPreferences = sanitizeNotificationPreferences({
        ...(userDoc.data().notificationPreferences || {}),
        ...notificationPreferences
      });
    }

    await userRef.update(updates);

    const updatedUser = await getUserProfile(userId);
    return sendSuccess(res, 'Profile updated successfully', updatedUser);
  } catch (error) {
    next(error);
  }
};

const deactivateAccount = async (req, res, next) => {
  try {
    const { password = null, reason } = req.body || {};
    const result = await deactivateUserAccount(req.user.id, {
      password,
      reason,
      actingUser: req.user
    });
    return sendSuccess(res, 'Account deactivated successfully', result);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getProfile,
  updateProfile,
  deactivateAccount
};
