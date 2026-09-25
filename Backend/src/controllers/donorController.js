const { query } = require('../config/database');
const { sendSuccess, sendNotFound } = require('../utils/response');
const { checkDonorEligibility, getDonations } = require('../services/donationService');

/**
 * Get profile of the authenticated donor
 */
const getDonorProfile = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const donors = await query(
      `SELECT u.id AS user_id, u.name, u.email, u.phone, u.role,
              d.id AS donor_id, d.blood_group, d.date_of_birth, d.gender,
              d.address, d.city, d.state, d.pincode, d.last_donation_date,
              d.created_at, d.updated_at
       FROM users u
       LEFT JOIN donors d ON u.id = d.user_id
       WHERE u.id = ? LIMIT 1`,
      [userId]
    );

    if (donors.length === 0) {
      return sendNotFound(res, 'Donor profile not found');
    }

    return sendSuccess(res, 'Donor profile retrieved successfully', donors[0]);
  } catch (error) {
    next(error);
  }
};

/**
 * Update authenticated donor profile
 */
const updateDonorProfile = async (req, res, next) => {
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

    // Check if donor record exists
    const existingDonor = await query('SELECT id FROM donors WHERE user_id = ?', [userId]);

    if (existingDonor.length === 0) {
      // Create donor record if missing
      await query(
        `INSERT INTO donors (user_id, blood_group, date_of_birth, gender, address, city, state, pincode, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
        [userId, blood_group || null, date_of_birth || null, gender || null, address || null, city || null, state || null, pincode || null]
      );
    } else {
      // Update donor record
      const donorUpdates = [];
      const donorParams = [];

      if (blood_group) { donorUpdates.push('blood_group = ?'); donorParams.push(blood_group.toUpperCase()); }
      if (date_of_birth !== undefined) { donorUpdates.push('date_of_birth = ?'); donorParams.push(date_of_birth); }
      if (gender) { donorUpdates.push('gender = ?'); donorParams.push(gender); }
      if (address !== undefined) { donorUpdates.push('address = ?'); donorParams.push(address); }
      if (city !== undefined) { donorUpdates.push('city = ?'); donorParams.push(city); }
      if (state !== undefined) { donorUpdates.push('state = ?'); donorParams.push(state); }
      if (pincode !== undefined) { donorUpdates.push('pincode = ?'); donorParams.push(pincode); }

      if (donorUpdates.length > 0) {
        donorUpdates.push('updated_at = NOW()');
        donorParams.push(userId);
        await query(`UPDATE donors SET ${donorUpdates.join(', ')} WHERE user_id = ?`, donorParams);
      }
    }

    // Fetch and return updated profile
    const updated = await query(
      `SELECT u.id AS user_id, u.name, u.email, u.phone, u.role,
              d.id AS donor_id, d.blood_group, d.date_of_birth, d.gender,
              d.address, d.city, d.state, d.pincode, d.last_donation_date
       FROM users u
       LEFT JOIN donors d ON u.id = d.user_id
       WHERE u.id = ?`,
      [userId]
    );

    return sendSuccess(res, 'Donor profile updated successfully', updated[0]);
  } catch (error) {
    next(error);
  }
};

/**
 * Get donations of the authenticated donor
 */
const getDonorDonations = async (req, res, next) => {
  try {
    const userId = req.user.id;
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
    const userId = req.user.id;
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
