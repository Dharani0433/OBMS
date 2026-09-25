const { query } = require('../config/database');
const { sendSuccess, sendNotFound } = require('../utils/response');
const { getBloodRequests } = require('../services/bloodRequestService');

/**
 * Get profile of authenticated recipient
 */
const getRecipientProfile = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const recipients = await query(
      `SELECT u.id AS user_id, u.name, u.email, u.phone, u.role,
              r.id AS recipient_id, r.blood_group, r.date_of_birth, r.gender,
              r.address, r.city, r.state, r.pincode, r.created_at, r.updated_at
       FROM users u
       LEFT JOIN recipients r ON u.id = r.user_id
       WHERE u.id = ? LIMIT 1`,
      [userId]
    );

    if (recipients.length === 0) {
      return sendNotFound(res, 'Recipient profile not found');
    }

    return sendSuccess(res, 'Recipient profile retrieved successfully', recipients[0]);
  } catch (error) {
    next(error);
  }
};

/**
 * Update authenticated recipient profile
 */
const updateRecipientProfile = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const {
      name,
      phone,
      blood_group,
      date_of_birth,
      gender,
      address,
      city,
      state,
      pincode
    } = req.body;

    // Update users table for name & phone if provided
    if (name || phone) {
      const userUpdates = [];
      const userParams = [];
      if (name) { userUpdates.push('name = ?'); userParams.push(name.trim()); }
      if (phone) { userUpdates.push('phone = ?'); userParams.push(phone.trim()); }
      userUpdates.push('updated_at = NOW()');
      userParams.push(userId);

      await query(`UPDATE users SET ${userUpdates.join(', ')} WHERE id = ?`, userParams);
    }

    // Check if recipient record exists
    const existing = await query('SELECT id FROM recipients WHERE user_id = ?', [userId]);

    if (existing.length === 0) {
      await query(
        `INSERT INTO recipients (user_id, blood_group, date_of_birth, gender, address, city, state, pincode, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
        [userId, blood_group || null, date_of_birth || null, gender || null, address || null, city || null, state || null, pincode || null]
      );
    } else {
      const updates = [];
      const params = [];

      if (blood_group) { updates.push('blood_group = ?'); params.push(blood_group.toUpperCase()); }
      if (date_of_birth !== undefined) { updates.push('date_of_birth = ?'); params.push(date_of_birth); }
      if (gender) { updates.push('gender = ?'); params.push(gender); }
      if (address !== undefined) { updates.push('address = ?'); params.push(address); }
      if (city !== undefined) { updates.push('city = ?'); params.push(city); }
      if (state !== undefined) { updates.push('state = ?'); params.push(state); }
      if (pincode !== undefined) { updates.push('pincode = ?'); params.push(pincode); }

      if (updates.length > 0) {
        updates.push('updated_at = NOW()');
        params.push(userId);
        await query(`UPDATE recipients SET ${updates.join(', ')} WHERE user_id = ?`, params);
      }
    }

    const updated = await query(
      `SELECT u.id AS user_id, u.name, u.email, u.phone, u.role,
              r.id AS recipient_id, r.blood_group, r.date_of_birth, r.gender,
              r.address, r.city, r.state, r.pincode
       FROM users u
       LEFT JOIN recipients r ON u.id = r.user_id
       WHERE u.id = ?`,
      [userId]
    );

    return sendSuccess(res, 'Recipient profile updated successfully', updated[0]);
  } catch (error) {
    next(error);
  }
};

/**
 * Get blood requests created by the authenticated recipient
 */
const getRecipientRequests = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const requests = await getBloodRequests({ recipientId: userId });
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
