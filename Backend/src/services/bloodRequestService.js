const { query, withTransaction } = require('../config/database');
const { computeInventoryStatus } = require('./inventoryService');

/**
 * Create a new blood request
 */
const createBloodRequest = async (requestData) => {
  const {
    recipient_id,
    blood_group,
    component = 'WHOLE_BLOOD',
    units_required,
    hospital,
    location = '',
    required_date,
    urgency = 'NORMAL',
    notes = ''
  } = requestData;

  const result = await query(
    `INSERT INTO blood_requests 
     (recipient_id, blood_group, component, units_required, hospital, location, required_date, urgency, status, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, NOW(), NOW())`,
    [
      recipient_id,
      blood_group.toUpperCase(),
      (component || 'WHOLE_BLOOD').toUpperCase(),
      parseInt(units_required, 10),
      hospital,
      location,
      required_date,
      (urgency || 'NORMAL').toUpperCase(),
      notes
    ]
  );

  return {
    id: result.insertId,
    recipient_id,
    blood_group: blood_group.toUpperCase(),
    component: (component || 'WHOLE_BLOOD').toUpperCase(),
    units_required: parseInt(units_required, 10),
    hospital,
    location,
    required_date,
    urgency: (urgency || 'NORMAL').toUpperCase(),
    status: 'PENDING',
    notes
  };
};

/**
 * Get list of blood requests with role-based filtering
 */
const getBloodRequests = async (filters = {}) => {
  let sql = `
    SELECT br.id, br.recipient_id, br.blood_group, br.component,
           br.units_required, br.hospital, br.location, br.required_date,
           br.urgency, br.status, br.notes, br.created_at, br.updated_at,
           u.name AS recipient_name, u.email AS recipient_email, u.phone AS recipient_phone
    FROM blood_requests br
    LEFT JOIN recipients r ON br.recipient_id = r.id OR br.recipient_id = r.user_id
    LEFT JOIN users u ON r.user_id = u.id OR br.recipient_id = u.id
    WHERE 1=1
  `;
  const params = [];

  if (filters.recipientId) {
    sql += ' AND (br.recipient_id = ? OR r.user_id = ?)';
    params.push(filters.recipientId, filters.recipientId);
  }

  if (filters.status) {
    sql += ' AND br.status = ?';
    params.push(filters.status.toUpperCase());
  }

  if (filters.urgency) {
    sql += ' AND br.urgency = ?';
    params.push(filters.urgency.toUpperCase());
  }

  if (filters.bloodGroup) {
    sql += ' AND br.blood_group = ?';
    params.push(filters.bloodGroup.toUpperCase());
  }

  sql += ' ORDER BY CASE br.urgency WHEN "EMERGENCY" THEN 1 WHEN "URGENT" THEN 2 ELSE 3 END, br.required_date ASC, br.id DESC';

  return await query(sql, params);
};

/**
 * Get a blood request by ID
 */
const getBloodRequestById = async (id) => {
  const requests = await query(
    `SELECT br.*, 
            u.name AS recipient_name, u.email AS recipient_email, u.phone AS recipient_phone
     FROM blood_requests br
     LEFT JOIN recipients r ON br.recipient_id = r.id OR br.recipient_id = r.user_id
     LEFT JOIN users u ON r.user_id = u.id OR br.recipient_id = u.id
     WHERE br.id = ?`,
    [id]
  );

  if (requests.length === 0) {
    const error = new Error(`Blood request with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  return requests[0];
};

/**
 * Update request status with business logic:
 * When approving/fulfilling:
 * 1. Lock available matching inventory rows (SELECT ... FOR UPDATE)
 * 2. Validate total available units >= required
 * 3. Safely deduct inventory across batches (earliest expiry first - FEFO)
 * 4. Update request status safely within atomic transaction
 */
const updateBloodRequest = async (id, updateData) => {
  const existing = await query('SELECT * FROM blood_requests WHERE id = ?', [id]);
  if (existing.length === 0) {
    const error = new Error(`Blood request with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  const current = existing[0];
  const targetStatus = updateData.status ? updateData.status.toUpperCase() : current.status;
  const isApproving = (targetStatus === 'APPROVED' || targetStatus === 'FULFILLED') &&
                      current.status !== 'APPROVED' && current.status !== 'FULFILLED';

  if (isApproving) {
    return await withTransaction(async (conn) => {
      // 1. Lock and fetch valid, non-expired matching inventory
      const [inventoryRows] = await conn.execute(
        `SELECT id, units_available, expiry_date, status 
         FROM blood_inventory 
         WHERE blood_group = ? AND component = ? AND expiry_date >= CURDATE() AND units_available > 0
         ORDER BY expiry_date ASC 
         FOR UPDATE`,
        [current.blood_group, current.component]
      );

      const totalAvailable = inventoryRows.reduce((acc, row) => acc + row.units_available, 0);
      const unitsNeeded = current.units_required;

      if (totalAvailable < unitsNeeded) {
        const error = new Error(
          `Insufficient inventory. Requested: ${unitsNeeded} units of ${current.blood_group} (${current.component}), but only ${totalAvailable} units available.`
        );
        error.statusCode = 409;
        throw error;
      }

      // 2. Safely deduct units using First Expiring, First Out (FEFO)
      let remainingToDeduct = unitsNeeded;
      for (const row of inventoryRows) {
        if (remainingToDeduct <= 0) break;

        const deduct = Math.min(row.units_available, remainingToDeduct);
        const newUnits = row.units_available - deduct;
        const newStatus = computeInventoryStatus(newUnits, row.expiry_date);

        await conn.execute(
          `UPDATE blood_inventory 
           SET units_available = ?, status = ?, updated_at = NOW() 
           WHERE id = ?`,
          [newUnits, newStatus, row.id]
        );

        remainingToDeduct -= deduct;
      }

      // 3. Update request status
      await conn.execute(
        `UPDATE blood_requests 
         SET status = ?, notes = COALESCE(?, notes), updated_at = NOW() 
         WHERE id = ?`,
        [targetStatus, updateData.notes || null, id]
      );

      return {
        ...current,
        status: targetStatus,
        notes: updateData.notes || current.notes
      };
    });
  }

  // Non-inventory status update or field update
  const newUnits = updateData.units_required !== undefined ? parseInt(updateData.units_required, 10) : current.units_required;
  const newUrgency = (updateData.urgency || current.urgency).toUpperCase();
  const newNotes = updateData.notes !== undefined ? updateData.notes : current.notes;

  await query(
    `UPDATE blood_requests 
     SET status = ?, units_required = ?, urgency = ?, notes = ?, updated_at = NOW() 
     WHERE id = ?`,
    [targetStatus, newUnits, newUrgency, newNotes, id]
  );

  return {
    ...current,
    status: targetStatus,
    units_required: newUnits,
    urgency: newUrgency,
    notes: newNotes
  };
};

/**
 * Delete a blood request
 */
const deleteBloodRequest = async (id, requestingUser) => {
  const existing = await query('SELECT * FROM blood_requests WHERE id = ?', [id]);
  if (existing.length === 0) {
    const error = new Error(`Blood request with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  const request = existing[0];
  // Only the creator (recipient) or ADMIN can delete
  if (requestingUser.role !== 'ADMIN' && request.recipient_id !== requestingUser.id) {
    const error = new Error('You are not authorized to delete this blood request');
    error.statusCode = 403;
    throw error;
  }

  await query('DELETE FROM blood_requests WHERE id = ?', [id]);
  return true;
};

module.exports = {
  createBloodRequest,
  getBloodRequests,
  getBloodRequestById,
  updateBloodRequest,
  deleteBloodRequest
};
