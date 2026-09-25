const { query, withTransaction } = require('../config/database');

/**
 * Get donor donation eligibility based on last donation date and configured interval
 */
const checkDonorEligibility = async (donorId) => {
  const eligibilityDays = parseInt(process.env.DONOR_ELIGIBILITY_DAYS, 10) || 90;

  // Find the most recent completed donation for this donor
  const donations = await query(
    `SELECT donation_date FROM donations 
     WHERE donor_id = ? AND status = 'COMPLETED'
     ORDER BY donation_date DESC LIMIT 1`,
    [donorId]
  );

  if (donations.length === 0) {
    return {
      isEligible: true,
      reason: 'No previous donations recorded. Eligible to donate immediately.',
      lastDonationDate: null,
      nextEligibleDate: new Date().toISOString().split('T')[0],
      daysUntilEligible: 0,
      configuredIntervalDays: eligibilityDays
    };
  }

  const lastDonation = new Date(donations[0].donation_date);
  const nextEligible = new Date(lastDonation);
  nextEligible.setDate(nextEligible.getDate() + eligibilityDays);

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const diffTime = nextEligible.getTime() - today.getTime();
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

  const isEligible = diffDays <= 0;

  return {
    isEligible,
    reason: isEligible
      ? 'Eligible to donate blood.'
      : `Must wait at least ${diffDays} more day(s) between blood donations.`,
    lastDonationDate: donations[0].donation_date,
    nextEligibleDate: nextEligible.toISOString().split('T')[0],
    daysUntilEligible: Math.max(0, diffDays),
    configuredIntervalDays: eligibilityDays
  };
};

/**
 * Create a new donation record
 */
const createDonation = async (donationData) => {
  const {
    donor_id,
    blood_bank_id,
    blood_group,
    component = 'WHOLE_BLOOD',
    units = 1,
    donation_date = new Date().toISOString().split('T')[0],
    status = 'SCHEDULED',
    notes = ''
  } = donationData;

  const normalizedStatus = (status || 'SCHEDULED').toUpperCase();

  // If created directly as COMPLETED, run within transaction to add inventory
  if (normalizedStatus === 'COMPLETED') {
    return await completeDonationTransaction({
      donor_id,
      blood_bank_id,
      blood_group,
      component,
      units,
      donation_date,
      notes
    });
  }

  const result = await query(
    `INSERT INTO donations 
     (donor_id, blood_bank_id, blood_group, component, units, donation_date, status, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
    [donor_id, blood_bank_id, blood_group.toUpperCase(), component.toUpperCase(), units, donation_date, normalizedStatus, notes]
  );

  return {
    id: result.insertId,
    donor_id,
    blood_bank_id,
    blood_group: blood_group.toUpperCase(),
    component: component.toUpperCase(),
    units,
    donation_date,
    status: normalizedStatus,
    notes
  };
};

/**
 * Execute atomic transaction when a donation is completed:
 * 1. Insert/update donation as COMPLETED
 * 2. Calculate expiry based on component (42 days for Whole Blood/RBC, 5 days for Platelets, 365 for Plasma)
 * 3. Insert or increment blood inventory
 * 4. Update donor's last_donation_date
 */
const completeDonationTransaction = async (data, existingDonationId = null) => {
  return await withTransaction(async (conn) => {
    let donationId = existingDonationId;

    if (!donationId) {
      const [insertResult] = await conn.execute(
        `INSERT INTO donations 
         (donor_id, blood_bank_id, blood_group, component, units, donation_date, status, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'COMPLETED', ?, NOW(), NOW())`,
        [data.donor_id, data.blood_bank_id, data.blood_group.toUpperCase(), data.component.toUpperCase(), data.units, data.donation_date, data.notes || '']
      );
      donationId = insertResult.insertId;
    } else {
      await conn.execute(
        `UPDATE donations 
         SET status = 'COMPLETED', updated_at = NOW(),
             units = COALESCE(?, units),
             notes = COALESCE(?, notes)
         WHERE id = ?`,
        [data.units || null, data.notes || null, donationId]
      );
    }

    // Expiry calculation
    const collectionDate = data.donation_date || new Date().toISOString().split('T')[0];
    const expiryDateObj = new Date(collectionDate);
    const component = (data.component || 'WHOLE_BLOOD').toUpperCase();
    const daysToAdd = component === 'PLATELETS' ? 5 : (component === 'PLASMA' ? 365 : 42);
    expiryDateObj.setDate(expiryDateObj.getDate() + daysToAdd);
    const expiryDate = expiryDateObj.toISOString().split('T')[0];

    // Insert new inventory batch for this donation
    await conn.execute(
      `INSERT INTO blood_inventory 
       (blood_group, component, units_available, collection_date, expiry_date, status, blood_bank_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'AVAILABLE', ?, NOW(), NOW())`,
      [data.blood_group.toUpperCase(), component, data.units, collectionDate, expiryDate, data.blood_bank_id]
    );

    // Update donor's last donation date
    if (data.donor_id) {
      await conn.execute(
        `UPDATE donors SET last_donation_date = ?, updated_at = NOW() WHERE id = ? OR user_id = ?`,
        [collectionDate, data.donor_id, data.donor_id]
      );
    }

    return {
      id: donationId,
      ...data,
      status: 'COMPLETED',
      collection_date: collectionDate,
      expiry_date: expiryDate
    };
  });
};

/**
 * Update donation status (handling inventory transaction if transitioned to COMPLETED)
 */
const updateDonation = async (id, updateData) => {
  const existing = await query('SELECT * FROM donations WHERE id = ?', [id]);
  if (existing.length === 0) {
    const error = new Error(`Donation with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  const current = existing[0];
  const targetStatus = updateData.status ? updateData.status.toUpperCase() : current.status;

  // Transitioning to COMPLETED triggers atomic inventory creation
  if (targetStatus === 'COMPLETED' && current.status !== 'COMPLETED') {
    return await completeDonationTransaction({
      donor_id: current.donor_id,
      blood_bank_id: current.blood_bank_id,
      blood_group: current.blood_group,
      component: current.component,
      units: updateData.units || current.units,
      donation_date: current.donation_date,
      notes: updateData.notes || current.notes
    }, id);
  }

  // Normal update
  const newUnits = updateData.units || current.units;
  const newNotes = updateData.notes !== undefined ? updateData.notes : current.notes;

  await query(
    `UPDATE donations 
     SET status = ?, units = ?, notes = ?, updated_at = NOW()
     WHERE id = ?`,
    [targetStatus, newUnits, newNotes, id]
  );

  return {
    id: parseInt(id, 10),
    donor_id: current.donor_id,
    blood_bank_id: current.blood_bank_id,
    blood_group: current.blood_group,
    component: current.component,
    units: newUnits,
    donation_date: current.donation_date,
    status: targetStatus,
    notes: newNotes
  };
};

/**
 * Get list of donations with optional filters
 */
const getDonations = async (filters = {}) => {
  let sql = `
    SELECT d.id, d.donor_id, d.blood_bank_id, d.blood_group, d.component,
           d.units, d.donation_date, d.status, d.notes, d.created_at,
           u.name AS donor_name, u.email AS donor_email, u.phone AS donor_phone,
           bb.name AS blood_bank_name, bb.city AS blood_bank_city
    FROM donations d
    LEFT JOIN donors dn ON d.donor_id = dn.id OR d.donor_id = dn.user_id
    LEFT JOIN users u ON dn.user_id = u.id OR d.donor_id = u.id
    LEFT JOIN blood_banks bb ON d.blood_bank_id = bb.id
    WHERE 1=1
  `;
  const params = [];

  if (filters.donorId) {
    sql += ' AND (d.donor_id = ? OR dn.user_id = ?)';
    params.push(filters.donorId, filters.donorId);
  }

  if (filters.bloodBankId) {
    sql += ' AND d.blood_bank_id = ?';
    params.push(filters.bloodBankId);
  }

  if (filters.status) {
    sql += ' AND d.status = ?';
    params.push(filters.status.toUpperCase());
  }

  sql += ' ORDER BY d.donation_date DESC, d.id DESC';

  return await query(sql, params);
};

/**
 * Get donation by ID
 */
const getDonationById = async (id) => {
  const list = await query(
    `SELECT d.*, 
            u.name AS donor_name, u.email AS donor_email,
            bb.name AS blood_bank_name
     FROM donations d
     LEFT JOIN donors dn ON d.donor_id = dn.id OR d.donor_id = dn.user_id
     LEFT JOIN users u ON dn.user_id = u.id OR d.donor_id = u.id
     LEFT JOIN blood_banks bb ON d.blood_bank_id = bb.id
     WHERE d.id = ?`,
    [id]
  );

  if (list.length === 0) {
    const error = new Error(`Donation record with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  return list[0];
};

module.exports = {
  checkDonorEligibility,
  createDonation,
  updateDonation,
  getDonations,
  getDonationById
};
