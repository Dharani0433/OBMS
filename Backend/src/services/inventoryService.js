const { admin, db, assertDatabaseAvailable } = require('../config/firebase');
const { toIsoString } = require('./authService');
const { isAuthorizedForBloodBank } = require('../middleware/roleMiddleware');
const { recordAuditLog } = require('./auditService');
const { BLOOD_GROUPS } = require('../validators/authValidator');

const BLOOD_INVENTORY_COLLECTION = 'bloodInventory';
const BLOOD_BANKS_COLLECTION = 'bloodBanks';

const VALID_INVENTORY_STATUSES = [
  'AVAILABLE',
  'QUARANTINE',
  'PENDING_SCREENING',
  'RESERVED',
  'USED',
  'EXPIRED',
  'DISCARDED'
];

const NON_RELEASABLE_STATUSES = ['QUARANTINE', 'PENDING_SCREENING', 'DISCARDED', 'USED', 'RESERVED'];

/**
 * Standardize Component Type to match Firestore Schema:
 * 'Whole Blood', 'Plasma', 'Platelets', 'Red Blood Cells'
 */
const normalizeComponentType = (type) => {
  if (!type) return 'Whole Blood';
  const clean = String(type).toUpperCase().replace(/[_-]/g, ' ').trim();
  if (clean.includes('PLATELET')) return 'Platelets';
  if (clean.includes('PLASMA') || clean === 'FFP') return 'Plasma';
  if (clean.includes('RED') || clean === 'RBC' || clean === 'PRBC') return 'Red Blood Cells';
  return 'Whole Blood';
};

/**
 * Determine dynamic status based on expiry, quantity, and screening/quarantine state.
 * Quarantined or pending-screening units NEVER resolve to AVAILABLE automatically.
 */
const computeInventoryStatus = (quantity, expiryDate, currentStatus = 'AVAILABLE') => {
  const expiry =
    expiryDate instanceof Date
      ? expiryDate
      : expiryDate && typeof expiryDate.toDate === 'function'
      ? expiryDate.toDate()
      : expiryDate
      ? new Date(expiryDate)
      : null;

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  if (expiry && expiry < today) {
    return 'EXPIRED';
  }

  const normalized = String(currentStatus || 'AVAILABLE').toUpperCase();
  if (NON_RELEASABLE_STATUSES.includes(normalized)) {
    return normalized;
  }

  if (quantity <= 0) {
    return 'USED';
  }

  return 'AVAILABLE';
};

/**
 * Authoritative single-source classification of an inventory record across stats, summaries, and tables.
 */
const classifyInventoryRecord = (data, refToday = null) => {
  const today = refToday ? new Date(refToday) : new Date();
  today.setHours(0, 0, 0, 0);

  const qty = Number(data?.unitsAvailable ?? data?.quantity ?? 0) || 0;
  const rawStatus = String(data?.rawStatus || data?.status || 'AVAILABLE').toUpperCase();
  const screeningStatus = String(data?.screeningStatus || 'PENDING_SCREENING').toUpperCase();
  const expiryDate =
    data?.expiryDate instanceof Date
      ? data.expiryDate
      : data?.expiryDate && typeof data.expiryDate.toDate === 'function'
      ? data.expiryDate.toDate()
      : data?.expiryDate
      ? new Date(data.expiryDate)
      : null;

  const validExpiry = expiryDate && !Number.isNaN(expiryDate.getTime()) ? expiryDate : null;
  const isExpired = Boolean(data?.isExpired) || Boolean(validExpiry && validExpiry < today) || rawStatus === 'EXPIRED';
  const effectiveStatus = computeInventoryStatus(qty, validExpiry, rawStatus);
  const isQuarantinedOrUnscreened =
    rawStatus === 'QUARANTINE' ||
    rawStatus === 'PENDING_SCREENING' ||
    (rawStatus !== 'USED' && rawStatus !== 'DISCARDED' && screeningStatus !== 'CLEARED');

  let bucket = 'OTHER';
  if (!isExpired && rawStatus === 'AVAILABLE' && screeningStatus === 'CLEARED') {
    bucket = 'CLEARED_AVAILABLE';
  } else if (!isExpired && (rawStatus === 'QUARANTINE' || rawStatus === 'PENDING_SCREENING' || (rawStatus === 'AVAILABLE' && screeningStatus !== 'CLEARED'))) {
    bucket = 'ACTIVE_QUARANTINED';
  } else if (isExpired && isQuarantinedOrUnscreened) {
    bucket = 'EXPIRED_QUARANTINED';
  } else if (isExpired && rawStatus !== 'USED' && rawStatus !== 'DISCARDED') {
    bucket = 'EXPIRED_CLEARED';
  }

  return {
    qty,
    rawStatus,
    screeningStatus,
    expiryDate: validExpiry,
    isExpired,
    effectiveStatus,
    isQuarantinedOrUnscreened,
    bucket
  };
};

/**
 * Authoritative summary aggregation across an inventory snapshot or array of records.
 */
const summarizeInventoryRecords = (records = []) => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const summary = {
    clearedAvailableUnits: 0,
    clearedAvailableBatches: 0,
    activeQuarantinedUnits: 0,
    activeQuarantinedBatches: 0,
    expiredQuarantinedUnits: 0,
    expiredQuarantinedBatches: 0,
    expiredClearedUnits: 0,
    expiredClearedBatches: 0,
    expiredBloodUnits: 0,
    expiredBatches: 0
  };

  records.forEach((doc) => {
    const data = typeof doc?.data === 'function' ? doc.data() : doc;
    if (!data) return;
    const c = classifyInventoryRecord(data, today);
    if (c.bucket === 'CLEARED_AVAILABLE') {
      summary.clearedAvailableBatches++;
      summary.clearedAvailableUnits += c.qty;
    } else if (c.bucket === 'ACTIVE_QUARANTINED') {
      summary.activeQuarantinedBatches++;
      summary.activeQuarantinedUnits += c.qty;
    } else if (c.bucket === 'EXPIRED_QUARANTINED') {
      summary.expiredQuarantinedBatches++;
      summary.expiredQuarantinedUnits += c.qty;
    } else if (c.bucket === 'EXPIRED_CLEARED') {
      summary.expiredClearedBatches++;
      summary.expiredClearedUnits += c.qty;
    }
  });

  summary.expiredBloodUnits = summary.expiredQuarantinedUnits + summary.expiredClearedUnits;
  summary.expiredBatches = summary.expiredQuarantinedBatches + summary.expiredClearedBatches;
  return summary;
};

/**
 * Format inventory document with both Firestore schema and backward-compatible properties
 */
const formatInventory = (docId, data, bankInfo = null) => {
  const collectedDate =
    data.collectedDate && typeof data.collectedDate.toDate === 'function'
      ? data.collectedDate.toDate()
      : data.collectedDate
      ? new Date(data.collectedDate)
      : null;
  const classified = classifyInventoryRecord(data);
  const { qty, rawStatus, screeningStatus, expiryDate, isExpired, isQuarantinedOrUnscreened, effectiveStatus: status, bucket } = classified;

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
    availableUnits: status === 'AVAILABLE' ? qty : 0,
    donationId: data.donationId || null,
    batchNumber: data.batchNumber || null,
    ttiStatus: data.ttiStatus || null,
    screeningNotes: data.screeningNotes || null,
    screeningStatus,
    collectedDate: collectedDate ? collectedDate.toISOString().split('T')[0] : null,
    collection_date: collectedDate ? collectedDate.toISOString().split('T')[0] : null,
    expiryDate: expiryDate ? expiryDate.toISOString().split('T')[0] : null,
    expiry_date: expiryDate ? expiryDate.toISOString().split('T')[0] : null,
    rawStatus,
    isExpired,
    isQuarantinedOrUnscreened,
    inventoryBucket: bucket,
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
  assertDatabaseAvailable();

  let queryRef = db.collection(BLOOD_INVENTORY_COLLECTION);

  if (filters.bloodGroup) {
    queryRef = queryRef.where('bloodGroup', '==', String(filters.bloodGroup).toUpperCase());
  }

  if (filters.bloodBankId) {
    queryRef = queryRef.where('bloodBankId', '==', String(filters.bloodBankId));
  }

  const snapshot = await queryRef.get();

  const bankIds = new Set();
  snapshot.docs.forEach((doc) => {
    const bankId = doc.data().bloodBankId;
    if (bankId) bankIds.add(bankId);
  });

  const banksMap = {};
  await Promise.all(
    Array.from(bankIds).map(async (bId) => {
      try {
        const bDoc = await db.collection(BLOOD_BANKS_COLLECTION).doc(bId).get();
        if (bDoc.exists) {
          banksMap[bId] = bDoc.data();
        }
      } catch (_) {}
    })
  );

  const cityFilter = filters.city ? String(filters.city).trim().toLowerCase() : '';
  const stateFilter = filters.state ? String(filters.state).trim().toLowerCase() : '';
  const pincodeFilter = filters.pincode ? String(filters.pincode).trim() : '';
  const searchFilter = filters.search ? String(filters.search).trim().toLowerCase() : '';
  const minQtyFilter = filters.minQuantity !== undefined ? Number(filters.minQuantity) : 0;

  const results = [];
  snapshot.forEach((doc) => {
    const data = doc.data();
    const bank = banksMap[data.bloodBankId] || null;
    const formatted = formatInventory(doc.id, data, bank);

    if (filters.component) {
      const normFilterComp = normalizeComponentType(filters.component);
      if (formatted.componentType !== normFilterComp) return;
    }

    // Strict public availability filter: exclude expired, quarantined, unscreened, discarded, used, and unverified/inactive bank stock
    if (filters.publicOnly) {
      if (formatted.status !== 'AVAILABLE' || formatted.screeningStatus !== 'CLEARED') {
        return;
      }
      if (!bank || bank.isActive === false || bank.isVerified !== true) {
        return;
      }
      // Redact internal donor/clinical batch notes from public read views
      formatted.donationId = null;
      formatted.screeningNotes = null;
      formatted.ttiStatus = 'CLEARED';
    } else if (filters.excludeExpired) {
      if (
        formatted.status === 'EXPIRED' ||
        formatted.status === 'QUARANTINE' ||
        formatted.status === 'PENDING_SCREENING' ||
        formatted.status === 'DISCARDED' ||
        formatted.screeningStatus !== 'CLEARED'
      ) {
        return;
      }
    }

    if (filters.status) {
      if (formatted.status.toUpperCase() !== String(filters.status).toUpperCase()) return;
    }
    if (cityFilter && !String(formatted.blood_bank_city || '').toLowerCase().includes(cityFilter)) {
      return;
    }
    if (stateFilter && !String(bank?.state || bank?.address?.state || '').toLowerCase().includes(stateFilter)) {
      return;
    }
    if (pincodeFilter && String(bank?.address?.pincode || '') !== pincodeFilter) {
      return;
    }
    if (searchFilter) {
      const matches = [formatted.blood_bank_name, formatted.blood_bank_city, formatted.bloodGroup, formatted.componentType]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(searchFilter));
      if (!matches) return;
    }
    if (Number.isFinite(minQtyFilter) && minQtyFilter > 0 && formatted.quantity < minQtyFilter) {
      return;
    }

    results.push(formatted);
  });

  results.sort((a, b) => {
    if (!a.expiryDate) return 1;
    if (!b.expiryDate) return -1;
    return new Date(a.expiryDate) - new Date(b.expiryDate);
  });

  return results;
};

const getInventoryByBloodGroup = async (bloodGroup, extraFilters = {}) => {
  const normalizedGroup = String(bloodGroup || '').toUpperCase();
  return await getAllInventory({ ...extraFilters, bloodGroup: normalizedGroup });
};

/**
 * Add a new blood inventory record
 */
const addInventory = async (payload, actingUser = { id: 'SYSTEM', role: 'ADMIN' }) => {
  assertDatabaseAvailable();

  const {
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
    batchNumber = null,
    donationId = null,
    status = 'QUARANTINE',
    screeningPassed = false
  } = payload;

  const chosenGroup = String(bloodGroup || blood_group || '').trim().toUpperCase();
  const chosenBankId = String(bloodBankId || blood_bank_id || '').trim();
  const rawQuantity = quantity !== undefined ? quantity : units_available;
  const numQuantity = parseInt(rawQuantity, 10);

  if (!chosenGroup || !BLOOD_GROUPS.includes(chosenGroup) || isNaN(numQuantity) || !chosenBankId) {
    const error = new Error('Valid bloodGroup, quantity/units, and bloodBankId are required');
    error.statusCode = 400;
    throw error;
  }

  if (numQuantity <= 0) {
    const error = new Error('Inventory quantity must be greater than zero');
    error.statusCode = 400;
    throw error;
  }

  if (!isAuthorizedForBloodBank(actingUser, chosenBankId)) {
    const error = new Error('Access denied. Staff cannot add inventory for another blood bank.');
    error.statusCode = 403;
    throw error;
  }

  // Verify blood bank exists
  const bankDoc = await db.collection(BLOOD_BANKS_COLLECTION).doc(chosenBankId).get();
  if (!bankDoc.exists) {
    const error = new Error(`Blood bank with ID ${chosenBankId} not found`);
    error.statusCode = 404;
    throw error;
  }

  const finalComponent = normalizeComponentType(componentType || component);
  const colDateStr = collectedDate || collection_date || new Date().toISOString().split('T')[0];
  const colDateObj = new Date(colDateStr);

  let expDateStr = expiryDate || expiry_date;
  if (!expDateStr) {
    const baseDate = new Date(colDateObj);
    const daysToAdd = finalComponent === 'Platelets' ? 5 : finalComponent === 'Plasma' ? 365 : 42;
    baseDate.setDate(baseDate.getDate() + daysToAdd);
    expDateStr = baseDate.toISOString().split('T')[0];
  }
  const expDateObj = new Date(expDateStr);

  if (isNaN(colDateObj.getTime()) || isNaN(expDateObj.getTime()) || expDateObj <= colDateObj) {
    const error = new Error('expiryDate must be a valid date later than collectedDate');
    error.statusCode = 400;
    throw error;
  }

  const requestedStatus = String(status || 'QUARANTINE').toUpperCase();
  if (!VALID_INVENTORY_STATUSES.includes(requestedStatus)) {
    const error = new Error(`Invalid inventory status: ${requestedStatus}`);
    error.statusCode = 400;
    throw error;
  }

  // Prevent quarantine bypass on creation:
  // Donation-linked batches always start in QUARANTINE; direct AVAILABLE creation requires screeningPassed=true AND ttiStatus='NEGATIVE'.
  const hasFullClearance =
    !donationId &&
    screeningPassed === true &&
    String(payload.ttiStatus || '').toUpperCase() === 'NEGATIVE';

  const effectiveStatus =
    requestedStatus === 'AVAILABLE' && !hasFullClearance
      ? 'QUARANTINE'
      : requestedStatus;

  const computedStatus = computeInventoryStatus(numQuantity, expDateObj, effectiveStatus);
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
    batchNumber: batchNumber ? String(batchNumber).trim().slice(0, 100) : null,
    screeningStatus: computedStatus === 'AVAILABLE' ? 'CLEARED' : 'PENDING_SCREENING',
    collectedDate: admin.firestore.Timestamp.fromDate(colDateObj),
    expiryDate: admin.firestore.Timestamp.fromDate(expDateObj),
    status: computedStatus,
    createdAt: now,
    updatedAt: now
  };

  await docRef.set(inventoryDoc);

  await recordAuditLog({
    userId: actingUser.id,
    action: 'ADD_INVENTORY',
    entity: 'bloodInventory',
    entityId: inventoryId,
    metadata: {
      bloodBankId: chosenBankId,
      bloodGroup: chosenGroup,
      componentType: finalComponent,
      quantity: numQuantity,
      status: computedStatus
    }
  });

  return formatInventory(inventoryId, inventoryDoc, bankDoc.data());
};

/**
 * Update an existing inventory record (with quarantine release gate & bank ownership check)
 */
const updateInventory = async (id, updateData, actingUser = { id: 'SYSTEM', role: 'ADMIN' }) => {
  assertDatabaseAvailable();

  const docRef = db.collection(BLOOD_INVENTORY_COLLECTION).doc(String(id));
  const doc = await docRef.get();

  if (!doc.exists) {
    const error = new Error(`Inventory record with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  const current = doc.data();

  if (!isAuthorizedForBloodBank(actingUser, current.bloodBankId)) {
    const error = new Error('Access denied. Staff cannot modify inventory belonging to another blood bank.');
    error.statusCode = 403;
    throw error;
  }

  const newBankId = updateData.bloodBankId || updateData.blood_bank_id || current.bloodBankId;
  if (String(newBankId) !== String(current.bloodBankId) && !isAuthorizedForBloodBank(actingUser, newBankId)) {
    const error = new Error('Access denied. Cannot transfer inventory to an unassigned blood bank.');
    error.statusCode = 403;
    throw error;
  }

  const newUnits =
    updateData.quantity !== undefined
      ? parseInt(updateData.quantity, 10)
      : updateData.units_available !== undefined
      ? parseInt(updateData.units_available, 10)
      : current.quantity;

  if (isNaN(newUnits) || newUnits < 0) {
    const error = new Error('Inventory quantity cannot be negative');
    error.statusCode = 400;
    throw error;
  }

  const newComponent =
    updateData.componentType || updateData.component
      ? normalizeComponentType(updateData.componentType || updateData.component)
      : current.componentType;

  const newGroup =
    updateData.bloodGroup || updateData.blood_group
      ? String(updateData.bloodGroup || updateData.blood_group).toUpperCase()
      : current.bloodGroup;

  if (!BLOOD_GROUPS.includes(newGroup)) {
    const error = new Error(`Invalid blood group: ${newGroup}`);
    error.statusCode = 400;
    throw error;
  }

  let newExpiryTimestamp = current.expiryDate;
  if (updateData.expiryDate || updateData.expiry_date) {
    const parsedExp = new Date(updateData.expiryDate || updateData.expiry_date);
    if (isNaN(parsedExp.getTime())) {
      const error = new Error('Invalid expiryDate');
      error.statusCode = 400;
      throw error;
    }
    newExpiryTimestamp = admin.firestore.Timestamp.fromDate(parsedExp);
  }

  const requestedStatus = updateData.status
    ? String(updateData.status).toUpperCase()
    : current.status;

  if (!VALID_INVENTORY_STATUSES.includes(requestedStatus)) {
    const error = new Error(`Invalid inventory status: ${requestedStatus}`);
    error.statusCode = 400;
    throw error;
  }

  // Enforce medical screening gate for quarantine -> AVAILABLE transition (cannot bypass via generic PUT)
  if (
    (current.status === 'QUARANTINE' || current.status === 'PENDING_SCREENING') &&
    requestedStatus === 'AVAILABLE'
  ) {
    if (
      updateData.screeningPassed !== true ||
      String(updateData.ttiStatus || '').toUpperCase() !== 'NEGATIVE'
    ) {
      const error = new Error(
        'Cannot release quarantined inventory to AVAILABLE without screeningPassed=true and ttiStatus=NEGATIVE clearance.'
      );
      error.statusCode = 400;
      throw error;
    }
  }

  // Prevent invalid status transitions from terminal DISCARDED/EXPIRED back to AVAILABLE
  if ((current.status === 'DISCARDED' || current.status === 'EXPIRED') && requestedStatus === 'AVAILABLE') {
    const error = new Error(`Cannot transition inventory from ${current.status} to AVAILABLE.`);
    error.statusCode = 409;
    throw error;
  }

  const newStatus = computeInventoryStatus(newUnits, newExpiryTimestamp, requestedStatus);

  const updates = {
    bloodGroup: newGroup,
    componentType: newComponent,
    bloodBankId: String(newBankId),
    quantity: newUnits,
    expiryDate: newExpiryTimestamp,
    status: newStatus,
    updatedAt: admin.firestore.Timestamp.now()
  };

  if (requestedStatus === 'AVAILABLE' && (updateData.screeningPassed === true || updateData.ttiCleared === true)) {
    updates.screeningStatus = 'CLEARED';
    updates.ttiStatus = String(updateData.ttiStatus || 'NEGATIVE').toUpperCase();
    if (updateData.screeningNotes !== undefined) {
      updates.screeningNotes = String(updateData.screeningNotes || '');
    }
    updates.releasedBy = actingUser.id;
    updates.releasedAt = admin.firestore.Timestamp.now();
  }

  await docRef.update(updates);

  await recordAuditLog({
    userId: actingUser.id,
    action:
      current.status === 'QUARANTINE' && newStatus === 'AVAILABLE'
        ? 'RELEASE_QUARANTINE_INVENTORY'
        : 'UPDATE_INVENTORY',
    entity: 'bloodInventory',
    entityId: String(id),
    metadata: {
      previousStatus: current.status,
      newStatus,
      quantity: newUnits
    }
  });

  const updatedDoc = await docRef.get();
  return formatInventory(id, updatedDoc.data());
};

/**
 * Medically supervised release of quarantined inventory batch to AVAILABLE
 */
const releaseQuarantinedInventory = async (
  id,
  { screeningPassed, ttiStatus, screeningNotes = '' },
  actingUser
) => {
  if (screeningPassed !== true || String(ttiStatus || '').toUpperCase() !== 'NEGATIVE') {
    const error = new Error(
      'Medical clearance requires screeningPassed=true and ttiStatus=NEGATIVE.'
    );
    error.statusCode = 400;
    throw error;
  }

  return await updateInventory(
    id,
    {
      status: 'AVAILABLE',
      screeningPassed: true,
      ttiCleared: true,
      ttiStatus: 'NEGATIVE',
      screeningNotes
    },
    actingUser
  );
};

/**
 * Delete / Discard an inventory record
 */
const deleteInventory = async (id, actingUser = { id: 'SYSTEM', role: 'ADMIN' }) => {
  assertDatabaseAvailable();

  const docRef = db.collection(BLOOD_INVENTORY_COLLECTION).doc(String(id));
  const doc = await docRef.get();

  if (!doc.exists) {
    const error = new Error(`Inventory record with ID ${id} not found`);
    error.statusCode = 404;
    throw error;
  }

  const current = doc.data();
  if (!isAuthorizedForBloodBank(actingUser, current.bloodBankId)) {
    const error = new Error('Access denied. Staff cannot delete inventory belonging to another blood bank.');
    error.statusCode = 403;
    throw error;
  }

  await docRef.delete();

  await recordAuditLog({
    userId: actingUser.id,
    action: 'DELETE_INVENTORY',
    entity: 'bloodInventory',
    entityId: String(id),
    metadata: { bloodBankId: current.bloodBankId, bloodGroup: current.bloodGroup }
  });

  return true;
};

/**
 * Compute expiring-soon (within N days), expired-not-discarded, and low-stock blood-group alerts
 */
const getInventoryAlerts = async ({
  bloodBankId = null,
  expiringWithinDays = 7,
  lowStockThreshold = 5
} = {}) => {
  assertDatabaseAvailable();
  const items = await getAllInventory(bloodBankId ? { bloodBankId } : {});
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const warnLimit = new Date(now.getTime() + Math.max(1, Number(expiringWithinDays) || 7) * 86400000);
  const groups = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
  const unitsByGroup = Object.fromEntries(groups.map((g) => [g, 0]));

  const expiringSoon = [];
  const expiredActive = [];
  const quarantinedPending = [];

  for (const item of items) {
    if (item.status === 'AVAILABLE' && item.screeningStatus === 'CLEARED') {
      if (Object.prototype.hasOwnProperty.call(unitsByGroup, item.bloodGroup)) {
        unitsByGroup[item.bloodGroup] += Number(item.quantity || 0);
      }
      if (item.expiryDate) {
        const expDate = new Date(item.expiryDate);
        if (!Number.isNaN(expDate.getTime()) && expDate <= warnLimit) {
          expiringSoon.push(item);
        }
      }
    } else if (item.status === 'EXPIRED' && item.rawStatus !== 'DISCARDED' && item.rawStatus !== 'EXPIRED') {
      expiredActive.push(item);
    } else if (item.status === 'QUARANTINE' || item.status === 'PENDING_SCREENING') {
      quarantinedPending.push(item);
    }
  }

  const threshold = Math.max(1, Number(lowStockThreshold) || 5);
  const lowStockGroups = groups
    .map((group) => ({ bloodGroup: group, availableUnits: unitsByGroup[group] }))
    .filter((entry) => entry.availableUnits < threshold);

  return {
    expiringWithinDays: Math.max(1, Number(expiringWithinDays) || 7),
    lowStockThreshold: threshold,
    unitsByGroup,
    lowStockGroups,
    expiringSoon,
    expiredActive,
    quarantinedCount: quarantinedPending.length
  };
};

module.exports = {
  VALID_INVENTORY_STATUSES,
  getAllInventory,
  getInventoryByBloodGroup,
  getInventoryAlerts,
  addInventory,
  updateInventory,
  releaseQuarantinedInventory,
  deleteInventory,
  computeInventoryStatus,
  normalizeComponentType,
  classifyInventoryRecord,
  summarizeInventoryRecords,
  formatInventory
};
