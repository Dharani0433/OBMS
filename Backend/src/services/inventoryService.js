const { admin, db } = require('../config/firebase');
const { toIsoString } = require('./authService');

const BLOOD_INVENTORY_COLLECTION = 'bloodInventory';
const BLOOD_BANKS_COLLECTION = 'bloodBanks';

/**
 * Standardize Component Type to match Firestore Schema:
 * 'Whole Blood', 'Plasma', 'Platelets', 'Red Blood Cells'
 */
const normalizeComponentType = (type) => {
  if (!type) return 'Whole Blood';
  const clean = String(type).toUpperCase().replace(/[_-]/g, ' ').trim();
  if (clean.includes('PLATELET')) return 'Platelets';
  if (clean.includes('PLASMA')) return 'Plasma';
  if (clean.includes('RED') || clean.includes('RBC')) return 'Red Blood Cells';
  return 'Whole Blood';
};

/**
 * Determine dynamic status based on expiry and quantity
 */
const computeInventoryStatus = (quantity, expiryDate, currentStatus = 'AVAILABLE') => {
  const expiry = expiryDate instanceof Date ? expiryDate : (expiryDate && typeof expiryDate.toDate === 'function' ? expiryDate.toDate() : new Date(expiryDate));
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  if (expiry && expiry < today) {
    return 'EXPIRED';
  }
  if (currentStatus === 'DISCARDED' || currentStatus === 'USED' || currentStatus === 'RESERVED') {
    return currentStatus;
  }
  if (quantity <= 0) {
    return 'USED';
  }
  return 'AVAILABLE';
};

/**
 * Format inventory document with both Firestore schema and backward-compatible properties
 */
const formatInventory = (docId, data, bankInfo = null) => {
  const expiryDate = data.expiryDate && typeof data.expiryDate.toDate === 'function' ? data.expiryDate.toDate() : (data.expiryDate ? new Date(data.expiryDate) : null);
  const collectedDate = data.collectedDate && typeof data.collectedDate.toDate === 'function' ? data.collectedDate.toDate() : (data.collectedDate ? new Date(data.collectedDate) : null);
  const qty = Number(data.quantity) || 0;
  const status = computeInventoryStatus(qty, expiryDate, data.status);

  return {
    id: docId,
    inventoryId: docId,
    bloodBankId: data.bloodBankId,
    blood_bank_id: data.bloodBankId,
    bloodGroup: data.bloodGroup,
    blood_group: data.bloodGroup,
    componentType: data.componentType,
    component: data.componentType,
    quantity: qty,
    units_available: qty,
    availableUnits: qty,
    donationId: data.donationId || null,
    collectedDate: collectedDate ? collectedDate.toISOString().split('T')[0] : null,
    collection_date: collectedDate ? collectedDate.toISOString().split('T')[0] : null,
    expiryDate: expiryDate ? expiryDate.toISOString().split('T')[0] : null,
    expiry_date: expiryDate ? expiryDate.toISOString().split('T')[0] : null,
    status,
    blood_bank_name: bankInfo ? bankInfo.name : null,
    blood_bank_city: bankInfo ? bankInfo.city : null,
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
    lastUpdated: toIsoString(data.updatedAt) ? toIsoString(data.updatedAt).split('T')[0] : null
  };
};

/**
 * Get all blood inventory from Firestore with optional filtering
 */
const getAllInventory = async (filters = {}) => {
  let queryRef = db.collection(BLOOD_INVENTORY_COLLECTION);

  if (filters.bloodGroup) {
    queryRef = queryRef.where('bloodGroup', '==', filters.bloodGroup.toUpperCase());
  }

  if (filters.bloodBankId) {
    queryRef = queryRef.where('bloodBankId', '==', String(filters.bloodBankId));
  }

  const snapshot = await queryRef.get();

  // Cache bank details for response enrichment
  const bankIds = new Set();
  snapshot.docs.forEach(doc => {
    const bankId = doc.data().bloodBankId;
    if (bankId) bankIds.add(bankId);
  });

  const banksMap = {};
  for (const bId of bankIds) {
    try {
      const bDoc = await db.collection(BLOOD_BANKS_COLLECTION).doc(bId).get();
      if (bDoc.exists) {
        banksMap[bId] = bDoc.data();
      }
    } catch (_) {}
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  let results = [];
  snapshot.forEach(doc => {
    const data = doc.data();
    const formatted = formatInventory(doc.id, data, banksMap[data.bloodBankId]);

    // Apply component filter if provided
    if (filters.component) {
      const normFilterComp = normalizeComponentType(filters.component);
      if (formatted.componentType !== normFilterComp) return;
    }

    // Apply expiry exclusion if requested
    if (filters.excludeExpired) {
      if (formatted.status === 'EXPIRED') return;
    }

    // Apply status filter if provided
    if (filters.status) {
      if (formatted.status.toUpperCase() !== String(filters.status).toUpperCase()) return;
    }

    results.push(formatted);
  });

  // Sort by expiry date ascending
  results.sort((a, b) => {
    if (!a.expiryDate) return 1;
    if (!b.expiryDate) return -1;
    return new Date(a.expiryDate) - new Date(b.expiryDate);
  });

  return results;
};

/**
 * Get inventory aggregated or listed by specific blood group
 */
const getInventoryByBloodGroup = async (bloodGroup) => {
  const normalizedGroup = bloodGroup.toUpperCase();
  return await getAllInventory({ bloodGroup: normalizedGroup });
};

/**
 * Add a new blood inventory record
 */
const addInventory = async ({
  bloodGroup,
  blood_group,
  component,
  componentType,
  quantity,
  units_available,
  collection_date,
  collectedDate,
  expiry_date,
  expiryDate,
  blood_bank_id,
  bloodBankId,
  donationId = null,
  status = 'AVAILABLE'
}) => {
  const chosenGroup = (bloodGroup || blood_group || '').toUpperCase();
  const chosenBankId = String(bloodBankId || blood_bank_id || '');
  const rawQuantity = quantity !== undefined ? quantity : units_available;
  const numQuantity = parseInt(rawQuantity, 10);

  if (!chosenGroup || isNaN(numQuantity) || !chosenBankId) {
    const error = new Error('bloodGroup, valid quantity/units, and bloodBankId are required');
    error.statusCode = 400;
    throw error;
  }

  if (numQuantity < 0) {
    const error = new Error('Inventory quantity cannot be negative');
    error.statusCode = 400;
    throw error;
  }

  const finalComponent = normalizeComponentType(componentType || component);
  const colDate = collectedDate || collection_date || new Date().toISOString().split('T')[0];

  // Calculate default expiry date if omitted
  let expDate = expiryDate || expiry_date;
  if (!expDate) {
    const baseDate = new Date(colDate);
    const daysToAdd = finalComponent === 'Platelets' ? 5 : (finalComponent === 'Plasma' ? 365 : 42);
    baseDate.setDate(baseDate.getDate() + daysToAdd);
    expDate = baseDate.toISOString().split('T')[0];
  }

  const computedStatus = computeInventoryStatus(numQuantity, expDate, status);
  const now = admin.firestore.Timestamp.now();

  const docRef = db.collection(BLOOD_INVENTORY_COLLECTION).doc();
  const inventoryId = docRef.id;

  const inventoryDoc = {
    inventoryId,
    bloodBankId: chosenBankId,
    bloodGroup: chosenGroup,
    componentType: finalComponent,
    quantity: numQuantity,
    donationId: donationId || null,
    collectedDate: admin.firestore.Timestamp.fromDate(new Date(colDate)),
    expiryDate: admin.firestore.Timestamp.fromDate(new Date(expDate)),
    status: computedStatus,
    createdAt: now,
    updatedAt: now
  };

  await docRef.set(inventoryDoc);

  return formatInventory(inventoryId, inventoryDoc);
};

/**
 * Update an existing inventory record
 */
const updateInventory = async (id, updateData) => {
  const docRef = db.collection(BLOOD_INVENTORY_COLLECTION).doc(String(id));
  const doc = await docRef.get();

  if (!doc.exists) {
    const error = new Error(`Inventory record with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  const current = doc.data();
  const newUnits = updateData.quantity !== undefined
    ? parseInt(updateData.quantity, 10)
    : (updateData.units_available !== undefined ? parseInt(updateData.units_available, 10) : current.quantity);

  if (newUnits < 0) {
    const error = new Error('Inventory quantity cannot be negative');
    error.statusCode = 400;
    throw error;
  }

  const newComponent = updateData.componentType || updateData.component
    ? normalizeComponentType(updateData.componentType || updateData.component)
    : current.componentType;

  const newGroup = updateData.bloodGroup || updateData.blood_group
    ? (updateData.bloodGroup || updateData.blood_group).toUpperCase()
    : current.bloodGroup;

  const newBankId = updateData.bloodBankId || updateData.blood_bank_id || current.bloodBankId;

  let newExpiryTimestamp = current.expiryDate;
  if (updateData.expiryDate || updateData.expiry_date) {
    newExpiryTimestamp = admin.firestore.Timestamp.fromDate(new Date(updateData.expiryDate || updateData.expiry_date));
  }

  const newStatus = computeInventoryStatus(
    newUnits,
    newExpiryTimestamp,
    updateData.status || current.status
  );

  const updates = {
    bloodGroup: newGroup,
    componentType: newComponent,
    bloodBankId: newBankId,
    quantity: newUnits,
    expiryDate: newExpiryTimestamp,
    status: newStatus,
    updatedAt: admin.firestore.Timestamp.now()
  };

  await docRef.update(updates);

  const updatedDoc = await docRef.get();
  return formatInventory(id, updatedDoc.data());
};

/**
 * Delete / Discard an inventory record
 */
const deleteInventory = async (id) => {
  const docRef = db.collection(BLOOD_INVENTORY_COLLECTION).doc(String(id));
  const doc = await docRef.get();

  if (!doc.exists) {
    const error = new Error(`Inventory record with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  await docRef.delete();
  return true;
};

module.exports = {
  getAllInventory,
  getInventoryByBloodGroup,
  addInventory,
  updateInventory,
  deleteInventory,
  computeInventoryStatus,
  normalizeComponentType,
  formatInventory
};
