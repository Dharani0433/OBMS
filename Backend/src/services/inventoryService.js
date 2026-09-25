const { query, withTransaction } = require('../config/database');

/**
 * Determine the dynamic status of a blood inventory record based on expiry and units
 */
const computeInventoryStatus = (units, expiryDate, currentStatus) => {
  if (expiryDate && new Date(expiryDate) < new Date(new Date().toDateString())) {
    return 'EXPIRED';
  }
  if (units <= 0) {
    return 'OUT_OF_STOCK';
  }
  if (units < 10) {
    return 'LOW';
  }
  return currentStatus === 'EXPIRED' ? 'AVAILABLE' : (currentStatus || 'AVAILABLE');
};

/**
 * Get all blood inventory with optional filters
 * Expired units are marked EXPIRED and filtered from active availability
 */
const getAllInventory = async (filters = {}) => {
  let sql = `
    SELECT bi.id, bi.blood_group, bi.component, bi.units_available,
           bi.collection_date, bi.expiry_date,
           CASE 
             WHEN bi.expiry_date < CURDATE() THEN 'EXPIRED'
             WHEN bi.units_available <= 0 THEN 'OUT_OF_STOCK'
             WHEN bi.units_available < 10 THEN 'LOW'
             ELSE bi.status
           END AS status,
           bi.blood_bank_id,
           bb.name AS blood_bank_name,
           bb.city AS blood_bank_city,
           bi.created_at, bi.updated_at
    FROM blood_inventory bi
    LEFT JOIN blood_banks bb ON bi.blood_bank_id = bb.id
    WHERE 1=1
  `;
  const params = [];

  if (filters.bloodGroup) {
    sql += ' AND bi.blood_group = ?';
    params.push(filters.bloodGroup.toUpperCase());
  }

  if (filters.component) {
    sql += ' AND bi.component = ?';
    params.push(filters.component.toUpperCase());
  }

  if (filters.bloodBankId) {
    sql += ' AND bi.blood_bank_id = ?';
    params.push(filters.bloodBankId);
  }

  if (filters.excludeExpired) {
    sql += ' AND bi.expiry_date >= CURDATE()';
  }

  sql += ' ORDER BY bi.expiry_date ASC, bi.id DESC';

  return await query(sql, params);
};

/**
 * Get inventory aggregated or list by specific blood group
 */
const getInventoryByBloodGroup = async (bloodGroup) => {
  const normalizedGroup = bloodGroup.toUpperCase();
  return await getAllInventory({ bloodGroup: normalizedGroup });
};

/**
 * Add a new blood inventory record
 */
const addInventory = async ({
  blood_group,
  component = 'WHOLE_BLOOD',
  units_available,
  collection_date = new Date().toISOString().split('T')[0],
  expiry_date,
  blood_bank_id,
  status = 'AVAILABLE'
}) => {
  const units = parseInt(units_available, 10);
  if (isNaN(units) || units < 0) {
    const error = new Error('Inventory units cannot be negative');
    error.statusCode = 400;
    throw error;
  }

  // Calculate default expiry date if omitted (35-42 days for whole blood/RBC, 5 days for platelets)
  let calculatedExpiry = expiry_date;
  if (!calculatedExpiry) {
    const baseDate = new Date(collection_date);
    const daysToAdd = component === 'PLATELETS' ? 5 : (component === 'PLASMA' ? 365 : 42);
    baseDate.setDate(baseDate.getDate() + daysToAdd);
    calculatedExpiry = baseDate.toISOString().split('T')[0];
  }

  const computedStatus = computeInventoryStatus(units, calculatedExpiry, status);

  const result = await query(
    `INSERT INTO blood_inventory 
     (blood_group, component, units_available, collection_date, expiry_date, status, blood_bank_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
    [blood_group.toUpperCase(), component.toUpperCase(), units, collection_date, calculatedExpiry, computedStatus, blood_bank_id]
  );

  return {
    id: result.insertId,
    blood_group: blood_group.toUpperCase(),
    component: component.toUpperCase(),
    units_available: units,
    collection_date,
    expiry_date: calculatedExpiry,
    status: computedStatus,
    blood_bank_id
  };
};

/**
 * Update an existing inventory record
 */
const updateInventory = async (id, updateData) => {
  const existing = await query('SELECT * FROM blood_inventory WHERE id = ?', [id]);
  if (existing.length === 0) {
    const error = new Error(`Inventory record with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  const current = existing[0];
  const newUnits = updateData.units_available !== undefined ? parseInt(updateData.units_available, 10) : current.units_available;

  if (newUnits < 0) {
    const error = new Error('Inventory units cannot be negative');
    error.statusCode = 400;
    throw error;
  }

  const newExpiry = updateData.expiry_date || current.expiry_date;
  const newStatus = computeInventoryStatus(newUnits, newExpiry, updateData.status || current.status);
  const newBloodGroup = (updateData.blood_group || current.blood_group).toUpperCase();
  const newComponent = (updateData.component || current.component).toUpperCase();
  const newBloodBankId = updateData.blood_bank_id || current.blood_bank_id;

  await query(
    `UPDATE blood_inventory 
     SET blood_group = ?, component = ?, units_available = ?, expiry_date = ?, status = ?, blood_bank_id = ?, updated_at = NOW()
     WHERE id = ?`,
    [newBloodGroup, newComponent, newUnits, newExpiry, newStatus, newBloodBankId, id]
  );

  return {
    id: parseInt(id, 10),
    blood_group: newBloodGroup,
    component: newComponent,
    units_available: newUnits,
    expiry_date: newExpiry,
    status: newStatus,
    blood_bank_id: newBloodBankId
  };
};

/**
 * Delete an inventory record
 */
const deleteInventory = async (id) => {
  const result = await query('DELETE FROM blood_inventory WHERE id = ?', [id]);
  if (result.affectedRows === 0) {
    const error = new Error(`Inventory record with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }
  return true;
};

module.exports = {
  getAllInventory,
  getInventoryByBloodGroup,
  addInventory,
  updateInventory,
  deleteInventory,
  computeInventoryStatus
};
