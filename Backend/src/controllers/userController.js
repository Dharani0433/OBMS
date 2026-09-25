const { query } = require('../config/database');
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
    const { name, phone } = req.body;

    // Prevent unauthorized role manipulation
    if (req.body.role) {
      return sendBadRequest(res, 'Role cannot be changed via profile update');
    }

    const updates = [];
    const params = [];

    if (name) {
      updates.push('name = ?');
      params.push(name.trim());
    }

    if (phone) {
      updates.push('phone = ?');
      params.push(phone.trim());
    }

    if (updates.length > 0) {
      updates.push('updated_at = NOW()');
      params.push(userId);

      await query(
        `UPDATE users SET ${updates.join(', ')} WHERE id = ?`,
        params
      );
    }

    // Fetch updated profile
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
