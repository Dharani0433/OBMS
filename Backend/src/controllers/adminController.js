const { query } = require('../config/database');
const { sendSuccess } = require('../utils/response');
const { getAllInventory } = require('../services/inventoryService');
const { getDonations } = require('../services/donationService');
const { getBloodRequests } = require('../services/bloodRequestService');

/**
 * Get Admin Dashboard Statistics
 */
const getDashboardStats = async (req, res, next) => {
  try {
    // Run aggregated queries safely
    const [userCounts] = await query(`
      SELECT 
        COUNT(*) AS total_users,
        SUM(CASE WHEN role = 'DONOR' THEN 1 ELSE 0 END) AS total_donors,
        SUM(CASE WHEN role = 'RECIPIENT' THEN 1 ELSE 0 END) AS total_recipients
      FROM users
    `);

    const [bankCounts] = await query(`
      SELECT COUNT(*) AS total_blood_banks FROM blood_banks
    `);

    const [inventoryCounts] = await query(`
      SELECT COALESCE(SUM(units_available), 0) AS total_blood_units 
      FROM blood_inventory 
      WHERE expiry_date >= CURDATE()
    `);

    const [requestCounts] = await query(`
      SELECT 
        SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END) AS pending_requests,
        SUM(CASE WHEN urgency = 'EMERGENCY' AND status = 'PENDING' THEN 1 ELSE 0 END) AS emergency_requests
      FROM blood_requests
    `);

    const [donationCounts] = await query(`
      SELECT COUNT(*) AS completed_donations 
      FROM donations 
      WHERE status = 'COMPLETED'
    `);

    const stats = {
      totalUsers: userCounts ? parseInt(userCounts.total_users || 0, 10) : 0,
      totalDonors: userCounts ? parseInt(userCounts.total_donors || 0, 10) : 0,
      totalRecipients: userCounts ? parseInt(userCounts.total_recipients || 0, 10) : 0,
      totalBloodBanks: bankCounts ? parseInt(bankCounts.total_blood_banks || 0, 10) : 0,
      totalBloodUnits: inventoryCounts ? parseInt(inventoryCounts.total_blood_units || 0, 10) : 0,
      pendingRequests: requestCounts ? parseInt(requestCounts.pending_requests || 0, 10) : 0,
      emergencyRequests: requestCounts ? parseInt(requestCounts.emergency_requests || 0, 10) : 0,
      completedDonations: donationCounts ? parseInt(donationCounts.completed_donations || 0, 10) : 0
    };

    return sendSuccess(res, 'Admin dashboard statistics retrieved successfully', stats);
  } catch (error) {
    next(error);
  }
};

/**
 * Get all users list for Admin
 */
const getAdminUsers = async (req, res, next) => {
  try {
    const { role, search } = req.query;

    let sql = `
      SELECT u.id, u.name, u.email, u.phone, u.role, u.created_at,
             COALESCE(d.blood_group, r.blood_group) AS blood_group,
             COALESCE(d.city, r.city) AS city
      FROM users u
      LEFT JOIN donors d ON u.id = d.user_id
      LEFT JOIN recipients r ON u.id = r.user_id
      WHERE 1=1
    `;
    const params = [];

    if (role) {
      sql += ' AND u.role = ?';
      params.push(role.toUpperCase());
    }

    if (search) {
      sql += ' AND (u.name LIKE ? OR u.email LIKE ? OR u.phone LIKE ?)';
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    sql += ' ORDER BY u.created_at DESC';

    const users = await query(sql, params);
    return sendSuccess(res, 'Admin users list retrieved successfully', users);
  } catch (error) {
    next(error);
  }
};

/**
 * Get all donations oversight for Admin
 */
const getAdminDonations = async (req, res, next) => {
  try {
    const donations = await getDonations(req.query);
    return sendSuccess(res, 'Admin donations list retrieved successfully', donations);
  } catch (error) {
    next(error);
  }
};

/**
 * Get all blood requests oversight for Admin
 */
const getAdminBloodRequests = async (req, res, next) => {
  try {
    const requests = await getBloodRequests(req.query);
    return sendSuccess(res, 'Admin blood requests retrieved successfully', requests);
  } catch (error) {
    next(error);
  }
};

/**
 * Get all inventory oversight for Admin
 */
const getAdminInventory = async (req, res, next) => {
  try {
    const inventory = await getAllInventory(req.query);
    return sendSuccess(res, 'Admin inventory list retrieved successfully', inventory);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getDashboardStats,
  getAdminUsers,
  getAdminDonations,
  getAdminBloodRequests,
  getAdminInventory
};
