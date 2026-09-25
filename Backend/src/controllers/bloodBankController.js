const { query } = require('../config/database');
const { sendSuccess, sendCreated, sendNotFound, sendBadRequest } = require('../utils/response');

/**
 * Get all blood banks with optional city/status filtering
 */
const getAllBloodBanks = async (req, res, next) => {
  try {
    const { city, state, status, search } = req.query;

    let sql = `
      SELECT bb.id, bb.name, bb.address, bb.city, bb.state, bb.pincode,
             bb.phone, bb.email, bb.operating_status, bb.created_at,
             COALESCE(SUM(bi.units_available), 0) AS available_units
      FROM blood_banks bb
      LEFT JOIN blood_inventory bi ON bb.id = bi.blood_bank_id AND bi.expiry_date >= CURDATE()
      WHERE 1=1
    `;
    const params = [];

    if (city) {
      sql += ' AND bb.city LIKE ?';
      params.push(`%${city}%`);
    }

    if (state) {
      sql += ' AND bb.state LIKE ?';
      params.push(`%${state}%`);
    }

    if (status) {
      sql += ' AND bb.operating_status = ?';
      params.push(status);
    }

    if (search) {
      sql += ' AND (bb.name LIKE ? OR bb.city LIKE ?)';
      params.push(`%${search}%`, `%${search}%`);
    }

    sql += ' GROUP BY bb.id ORDER BY bb.name ASC';

    const bloodBanks = await query(sql, params);
    return sendSuccess(res, 'Blood banks retrieved successfully', bloodBanks);
  } catch (error) {
    next(error);
  }
};

/**
 * Get blood bank details by ID
 */
const getBloodBankById = async (req, res, next) => {
  try {
    const { id } = req.params;
    const results = await query(
      `SELECT bb.*, COALESCE(SUM(bi.units_available), 0) AS available_units
       FROM blood_banks bb
       LEFT JOIN blood_inventory bi ON bb.id = bi.blood_bank_id AND bi.expiry_date >= CURDATE()
       WHERE bb.id = ?
       GROUP BY bb.id`,
      [id]
    );

    if (results.length === 0) {
      return sendNotFound(res, `Blood bank with ID ${id} not found`);
    }

    return sendSuccess(res, 'Blood bank details retrieved successfully', results[0]);
  } catch (error) {
    next(error);
  }
};

/**
 * Create a new blood bank record (Admin or Blood Bank staff)
 */
const createBloodBank = async (req, res, next) => {
  try {
    const { name, address, city, state, pincode, phone, email, operating_status } = req.body;

    if (!name || !city || !phone) {
      return sendBadRequest(res, 'Name, city, and phone number are required fields for a blood bank');
    }

    const result = await query(
      `INSERT INTO blood_banks 
       (name, address, city, state, pincode, phone, email, operating_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
      [
        name.trim(),
        address || '',
        city.trim(),
        state || '',
        pincode || '',
        phone.trim(),
        email ? email.trim() : null,
        operating_status || 'Open 24/7'
      ]
    );

    const newBloodBank = {
      id: result.insertId,
      name,
      address,
      city,
      state,
      pincode,
      phone,
      email,
      operating_status: operating_status || 'Open 24/7'
    };

    return sendCreated(res, 'Blood bank created successfully', newBloodBank);
  } catch (error) {
    next(error);
  }
};

/**
 * Update an existing blood bank record
 */
const updateBloodBank = async (req, res, next) => {
  try {
    const { id } = req.params;
    const existing = await query('SELECT * FROM blood_banks WHERE id = ?', [id]);

    if (existing.length === 0) {
      return sendNotFound(res, `Blood bank with ID ${id} not found`);
    }

    const { name, address, city, state, pincode, phone, email, operating_status } = req.body;
    const updates = [];
    const params = [];

    if (name) { updates.push('name = ?'); params.push(name.trim()); }
    if (address !== undefined) { updates.push('address = ?'); params.push(address); }
    if (city) { updates.push('city = ?'); params.push(city.trim()); }
    if (state !== undefined) { updates.push('state = ?'); params.push(state); }
    if (pincode !== undefined) { updates.push('pincode = ?'); params.push(pincode); }
    if (phone) { updates.push('phone = ?'); params.push(phone.trim()); }
    if (email !== undefined) { updates.push('email = ?'); params.push(email); }
    if (operating_status) { updates.push('operating_status = ?'); params.push(operating_status); }

    if (updates.length > 0) {
      updates.push('updated_at = NOW()');
      params.push(id);
      await query(`UPDATE blood_banks SET ${updates.join(', ')} WHERE id = ?`, params);
    }

    const updated = await query('SELECT * FROM blood_banks WHERE id = ?', [id]);
    return sendSuccess(res, 'Blood bank updated successfully', updated[0]);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getAllBloodBanks,
  getBloodBankById,
  createBloodBank,
  updateBloodBank
};
