const { admin, db } = require('../config/firebase');
const { sendSuccess, sendBadRequest, sendNotFound } = require('../utils/response');
const { getUserProfile } = require('../services/authService');

/**
 * Get profile of authenticated user
 */
const getProfile = async (req, res, next) => {
  try {
    const user = await getUserProfile(req.user.id);
    return sendSuccess(res, 'User profile retrieved successfully', user);
  } catch (error) {
    next(error);
  }
};

/**
 * Update authenticated user's profile
 * Security constraint: Cannot change user role through normal profile update
 */
const updateProfile = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const { name, phone, address, dateOfBirth, gender, profileImageUrl } = req.body;

    // Prevent unauthorized role manipulation
    if (req.body.role) {
      return sendBadRequest(res, 'Role cannot be changed via profile update');
    }

    const userRef = db.collection('users').doc(String(userId));
    const userDoc = await userRef.get();

    if (!userDoc.exists) {
      return sendNotFound(res, 'User profile not found');
    }

    const updates = {
      updatedAt: admin.firestore.Timestamp.now()
    };

    if (name) updates.name = name.trim();
    if (phone) updates.phone = phone.trim();
    if (profileImageUrl !== undefined) updates.profileImageUrl = profileImageUrl;
    if (gender) updates.gender = String(gender).toUpperCase();
    if (dateOfBirth) {
      updates.dateOfBirth = admin.firestore.Timestamp.fromDate(new Date(dateOfBirth));
    }
    if (address !== undefined) {
      updates.address = typeof address === 'object' ? address : { street: address };
    }

    await userRef.update(updates);

    // Fetch and return updated profile
    const updatedUser = await getUserProfile(userId);
    return sendSuccess(res, 'Profile updated successfully', updatedUser);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getProfile,
  updateProfile
};
